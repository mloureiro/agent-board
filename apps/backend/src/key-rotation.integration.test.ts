import {
  deriveKeys,
  generateDataKey,
  generateMachineKey,
  KEY_ROTATION_REFUSAL,
  machineKeyRecordBinding,
  machineKeyRecordJson,
  ROTATING_HEADER,
  seal,
  wrapDataKey,
  wrapForMachine,
  type Keys,
  type KeySlot,
} from '@agent-board/shared';
import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appUsers,
  linkRules,
  machines,
  notes,
  schedules,
  sharedAgents,
  taskPrs,
  tasks,
  titleRules,
  transcriptEvents,
  transcriptRuns,
} from './db/schema';
import { buildServer } from './server';
import { beginRotation, ROTATION_TABLES, type RotationTable } from './services/keyRotation';
import { Changes } from './services/changes';
import type { MachineAnswer } from './test/client';
import { asOwner, caller, SEALED, testConfig, useTestDb } from './test/helpers';

const { db, admin } = useTestDb();

const OWNER = 'jascha';
const NEW = '1111111111111111';
const BLIND = `abh1.${'B'.repeat(43)}`;
const RESEALED = `abe1.${'R'.repeat(40)}`;

let dataKey: Uint8Array;
let keys: Keys;
let newDataKey: Uint8Array;
let newKeys: Keys;
let slots: KeySlot[];
let newSlots: KeySlot[];
let index: string;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeEach(async () => {
  app = await buildServer(testConfig, db);
  dataKey = generateDataKey();
  keys = await deriveKeys(dataKey, OWNER);
  newDataKey = generateDataKey();
  newKeys = await deriveKeys(newDataKey, OWNER);
  const wrap = async (key: Uint8Array): Promise<KeySlot[]> => {
    const wrapped = await wrapDataKey(key, generateDataKey());
    return [
      { kind: 'passphrase', kdf: 'argon2id', m: 65536, t: 3, p: 1, salt: 'A'.repeat(22), wrapped },
      { kind: 'recovery', wrapped },
    ];
  };
  slots = await wrap(dataKey);
  newSlots = await wrap(newDataKey);
  index = await seal(newKeys, 'key.index', 'index', Buffer.from(generateDataKey()).toString('base64url'));
  await caller(db).keys.setup({ keyId: keys.keyId, slots });
});

const jascha = () => caller(db);
const begin = (overrides: Partial<Parameters<ReturnType<typeof jascha>['keys']['rotation']['begin']>[0]> = {}) =>
  jascha().keys.rotation.begin({ keyId: keys.keyId, newKeyId: NEW, slots: newSlots, index, ...overrides });

const storedUser = async () => (await admin.select().from(appUsers).where(eq(appUsers.username, OWNER)))[0]!;
const stored = async (name: string) =>
  (
    await admin
      .select()
      .from(machines)
      .where(and(eq(machines.name, name), eq(machines.owner, OWNER)))
  )[0]!;

async function machine(name: string, features = '') {
  const { token } = await jascha().machines.issue({ name });
  return async (command: string, payload: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/machine/${command}`,
      headers: { authorization: `Bearer ${token}`, ...(features === '' ? {} : { 'x-board-features': features }) },
      payload,
    });
    return { status: res.statusCode, json: res.json() as MachineAnswer['json'], headers: res.headers };
  };
}

async function grantedMachine(name: string, features = 'key.rotation') {
  const call = await machine(name, features);
  const { publicKey } = await generateMachineKey();
  await call('request-key', { body: { publicKey } });
  const grant = await wrapForMachine({ owner: OWNER, machine: name, keyId: keys.keyId, dataKey, publicKey });
  const record = await seal(
    keys,
    'machine.key',
    machineKeyRecordBinding(name).context,
    machineKeyRecordJson(publicKey),
  );
  await jascha().machines.grantKey({ name, publicKey, grant, record, keyId: keys.keyId });
  return { call, publicKey };
}

const newGrant = async (name: string, publicKey: string) => ({
  name,
  publicKey,
  grant: await wrapForMachine({ owner: OWNER, machine: name, keyId: NEW, dataKey: newDataKey, publicKey }),
});

/** One row of every table a rotation re-seals, under the key a board that never rotated has. */
async function seedBoard(): Promise<Record<RotationTable, Record<string, string | number>>> {
  const task = { title: SEALED, input: SEALED, position: 0 };
  await asOwner(db, OWNER, async (tx) => {
    await tx.insert(tasks).values({ id: 't1', ...task, workdir: SEALED, dedupeKey: BLIND, head: BLIND });
    await tx.insert(schedules).values({
      id: 's1',
      title: SEALED,
      input: SEALED,
      everyMs: 3_600_000,
      anchorAt: new Date('2026-01-01T00:00:00Z'),
    });
    await tx.insert(notes).values({ id: 'n1', taskId: 't1', author: 'user', kind: 'comment', body: SEALED });
    await tx.insert(taskPrs).values({ id: 'p1', taskId: 't1', pr: SEALED });
    await tx.insert(machines).values({ name: 'seeded', tokenHash: 'a'.repeat(64), dirs: SEALED, dirsIndex: BLIND });
    await tx.insert(sharedAgents).values({ version: 3, document: SEALED });
    await tx.insert(linkRules).values({ version: 2, document: SEALED });
    await tx.insert(titleRules).values({ version: 4, document: SEALED });
    await tx.insert(transcriptRuns).values({
      id: 'run-0001-aaaa',
      taskId: 't1',
      machine: 'laptop',
      startedAt: new Date('2026-02-01T00:00:00Z'),
      lastEventAt: new Date('2026-02-01T00:01:00Z'),
    });
    await tx.insert(transcriptEvents).values({
      runId: 'run-0001-aaaa',
      seq: 0,
      at: new Date('2026-02-01T00:00:01Z'),
      kind: 'text',
      data: SEALED,
      output: SEALED,
    });
  });
  return {
    task: { id: 't1' },
    schedule: { id: 's1' },
    note: { id: 'n1' },
    task_pr: { id: 'p1' },
    machine: { name: 'seeded' },
    shared_agents: { version: 3 },
    link_rules: { version: 2 },
    title_rules: { version: 4 },
    transcript_event: { runId: 'run-0001-aaaa', seq: 0 },
  };
}

/** The sealed columns `seedBoard` fills; a column the seed leaves empty is not offered, since some are only valid in some rows. */
const SEEDED_COLUMNS: Record<RotationTable, string[]> = {
  task: ['title', 'input', 'workdir'],
  schedule: ['title', 'input'],
  note: ['body'],
  task_pr: ['pr'],
  machine: ['dirs'],
  shared_agents: ['document'],
  link_rules: ['document'],
  title_rules: ['document'],
  transcript_event: ['data', 'output'],
};

const batchOf = (table: RotationTable, key: Record<string, string | number>) => ({
  ...key,
  ...Object.fromEntries(SEEDED_COLUMNS[table].map((property) => [property, RESEALED])),
});

async function resealEverything(rows: Awaited<ReturnType<typeof seedBoard>>) {
  for (const table of ROTATION_TABLES)
    await jascha().keys.rotation.reseal({ newKeyId: NEW, table, rows: [batchOf(table, rows[table])], cursor: null });
}

describe('beginning a rotation', () => {
  it('stores where it goes and what will become the board’s, and shows it to keys.get', async () => {
    await begin();
    const state = await jascha().keys.get();
    expect(state).toMatchObject({
      keyId: keys.keyId,
      slots,
      previousKeyId: null,
      index: null,
      rotation: { newKeyId: NEW, slots: newSlots, done: [], cursor: null },
    });
    expect(JSON.stringify(state)).not.toContain(index);
  });

  it('is refused while a task runs, names the tasks and leaves no rotation behind', async () => {
    await asOwner(db, OWNER, (tx) =>
      tx.insert(tasks).values({
        id: 'busy1',
        title: SEALED,
        input: SEALED,
        position: 0,
        status: 'running',
        machine: 'laptop',
        runId: 'runtoken-1234567890',
        runStartedAt: new Date(),
      }),
    );
    await expect(begin()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('busy1') });
    expect((await storedUser()).rotation).toBeNull();
  });

  it('is refused for a key id that is not the board’s, for the same key, and while one is open', async () => {
    await expect(begin({ keyId: 'ffffffffffffffff' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(begin({ newKeyId: keys.keyId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await begin();
    await expect(begin({ newKeyId: '2222222222222222' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('already open'),
    });
    expect((await storedUser()).rotation).toMatchObject({ newKeyId: NEW });
  });

  it('is refused with plain text as the index and on a board without a key', async () => {
    await expect(begin({ index: 'plain' })).rejects.toThrow();
    await expect(
      caller(db, 'carol').keys.rotation.begin({ keyId: keys.keyId, newKeyId: NEW, slots: newSlots, index }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('applying a batch', () => {
  it.each(ROTATION_TABLES)('replaces the sealed columns of a %s row and nothing else', async (table) => {
    const rows = await seedBoard();
    await begin();
    expect(
      await jascha().keys.rotation.reseal({ newKeyId: NEW, table, rows: [batchOf(table, rows[table])], cursor: null }),
    ).toEqual({
      updated: 1,
      skipped: 0,
    });
    const [row] = await admin.select().from(taskTableOf(table));
    expect(row).toMatchObject(Object.fromEntries(SEEDED_COLUMNS[table].map((property) => [property, RESEALED])));
    if (table === 'task') expect(row).toMatchObject({ dedupeKey: BLIND, head: BLIND });
    if (table === 'machine') expect(row).toMatchObject({ dirsIndex: BLIND });
  });

  it('skips a row that is gone or names no sealed column, and writes the rest', async () => {
    const rows = await seedBoard();
    await begin();
    const result = await jascha().keys.rotation.reseal({
      newKeyId: NEW,
      table: 'task',
      rows: [{ id: 'gone', title: RESEALED }, { id: 't1' }, { id: 't1', title: RESEALED }],
      cursor: null,
    });
    expect(result).toEqual({ updated: 1, skipped: 2 });
    expect((await admin.select().from(tasks))[0]).toMatchObject({ id: rows.task['id'], title: RESEALED });
  });

  it('refuses plain text, an unknown column and a bad key, and writes none of the batch', async () => {
    await seedBoard();
    await begin();
    const apply = (row: Record<string, string | number>) =>
      jascha().keys.rotation.reseal({
        newKeyId: NEW,
        table: 'task',
        rows: [{ id: 't1', title: RESEALED }, row],
        cursor: 'c1',
      });
    const bad: Record<string, string | number>[] = [
      { id: 't1', title: 'plain' },
      { id: 't1', status: 'done' },
      { id: '../x', title: RESEALED },
      { id: 't1', dedupeKey: BLIND },
    ];
    for (const row of bad) await expect(apply(row)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect((await admin.select().from(tasks))[0]).toMatchObject({ title: SEALED });
    expect((await storedUser()).rotation).toMatchObject({ cursor: null, done: [] });
  });

  it('stores the cursor with the batch, and marks the table done when the cursor is null', async () => {
    const rows = await seedBoard();
    await begin();
    await jascha().keys.rotation.reseal({
      newKeyId: NEW,
      table: 'task',
      rows: [batchOf('task', rows.task)],
      cursor: 'page2',
    });
    expect((await jascha().keys.get())?.rotation).toMatchObject({
      done: [],
      cursor: { table: 'task', after: 'page2' },
    });
    await jascha().keys.rotation.reseal({ newKeyId: NEW, table: 'task', rows: [], cursor: null });
    expect((await jascha().keys.get())?.rotation).toMatchObject({ done: ['task'], cursor: null });
  });

  it('is idempotent: a replayed batch changes nothing and does not rewind a finished table', async () => {
    const rows = await seedBoard();
    await begin();
    const apply = (cursor: string | null) =>
      jascha().keys.rotation.reseal({ newKeyId: NEW, table: 'task', rows: [batchOf('task', rows.task)], cursor });
    await apply(null);
    await jascha().keys.rotation.reseal({ newKeyId: NEW, table: 'schedule', rows: [], cursor: 'mid' });
    const before = await storedUser();
    await apply('stale');
    expect((await storedUser()).rotation).toEqual(before.rotation);
    expect((await admin.select().from(tasks))[0]).toMatchObject({ title: RESEALED });
  });

  it('is refused without an open rotation or for another key, and never inserts a row', async () => {
    await seedBoard();
    const apply = (newKeyId: string) =>
      jascha().keys.rotation.reseal({
        newKeyId,
        table: 'task',
        rows: [{ id: 'fresh', title: RESEALED }],
        cursor: null,
      });
    await expect(apply(NEW)).rejects.toMatchObject({ code: 'CONFLICT' });
    await begin();
    await expect(apply('2222222222222222')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await apply(NEW)).toEqual({ updated: 0, skipped: 1 });
    expect(await admin.select().from(tasks)).toHaveLength(1);
  });

  it('does not reach the rows of another user', async () => {
    await seedBoard();
    await caller(db, 'carol').keys.setup({ keyId: keys.keyId, slots });
    await asOwner(db, 'carol', (tx) =>
      tx.insert(tasks).values({ id: 'carol1', title: SEALED, input: SEALED, position: 0 }),
    );
    await begin();
    expect(
      await jascha().keys.rotation.reseal({
        newKeyId: NEW,
        table: 'task',
        rows: [{ id: 'carol1', title: RESEALED }],
        cursor: null,
      }),
    ).toEqual({ updated: 0, skipped: 1 });
    expect((await admin.select().from(tasks).where(eq(tasks.id, 'carol1')))[0]).toMatchObject({ title: SEALED });
  });
});

function taskTableOf(table: RotationTable) {
  return {
    task: tasks,
    schedule: schedules,
    note: notes,
    task_pr: taskPrs,
    machine: machines,
    shared_agents: sharedAgents,
    link_rules: linkRules,
    title_rules: titleRules,
    transcript_event: transcriptEvents,
  }[table];
}

describe('while a rotation is open', () => {
  it('refuses every mutation outside the rotation, with the refusal the browser recognises', async () => {
    await begin();
    const refused = { code: 'PRECONDITION_FAILED', message: KEY_ROTATION_REFUSAL };
    await expect(jascha().machines.issue({ name: 'laptop' })).rejects.toMatchObject(refused);
    await expect(jascha().keys.replaceSlots({ keyId: keys.keyId, slots })).rejects.toMatchObject(refused);
    await expect(jascha().titleRules.set({ document: SEALED, version: 1, expectedVersion: 0 })).rejects.toMatchObject(
      refused,
    );
    expect(await admin.select().from(machines)).toHaveLength(0);
  });

  it('still answers queries, the rotation procedures and the deletion of the board', async () => {
    await begin();
    expect(await jascha().me()).toMatchObject({ keyId: keys.keyId });
    expect(await jascha().machines.list()).toEqual([]);
    await jascha().keys.rotation.abort({ newKeyId: NEW });
    await begin();
    await jascha().account.delete({ username: OWNER });
    expect(await admin.select().from(appUsers)).toEqual([]);
  });

  it('answers a machine with 503 and the rotating header, except for the handshake and the key commands', async () => {
    const laptop = await machine('laptop');
    await begin();
    for (const command of ['list-tasks', 'list-machines', 'get-agents', 'transcript']) {
      const answer = await laptop(command);
      expect(answer.status).toBe(503);
      expect(answer.json).toEqual({ error: KEY_ROTATION_REFUSAL });
      expect(answer.headers[ROTATING_HEADER]).toBe('1');
    }
    for (const command of ['version', 'get-key']) expect((await laptop(command)).status).toBe(200);
    expect((await laptop('request-key', { body: { publicKey: (await generateMachineKey()).publicKey } })).status).toBe(
      200,
    );
    expect((await laptop('version')).headers[ROTATING_HEADER]).toBeUndefined();
  });

  it('lets a machine work again once the rotation is closed', async () => {
    const laptop = await machine('laptop');
    await begin();
    expect((await laptop('list-tasks')).status).toBe(503);
    await jascha().keys.rotation.abort({ newKeyId: NEW });
    expect((await laptop('list-tasks')).status).toBe(200);
  });
});

describe('aborting', () => {
  it('closes a rotation nothing was applied to', async () => {
    await begin();
    await jascha().keys.rotation.abort({ newKeyId: NEW });
    expect((await storedUser()).rotation).toBeNull();
    await begin();
  });

  it('is refused once a batch was applied, and for another key', async () => {
    const rows = await seedBoard();
    await begin();
    await expect(jascha().keys.rotation.abort({ newKeyId: '2222222222222222' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await jascha().keys.rotation.reseal({
      newKeyId: NEW,
      table: 'task',
      rows: [batchOf('task', rows.task)],
      cursor: 'page2',
    });
    await expect(jascha().keys.rotation.abort({ newKeyId: NEW })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await storedUser()).rotation).not.toBeNull();
  });
});

describe('committing', () => {
  it('is refused until every table is done, and changes nothing', async () => {
    const rows = await seedBoard();
    await begin();
    await jascha().keys.rotation.reseal({
      newKeyId: NEW,
      table: 'task',
      rows: [batchOf('task', rows.task)],
      cursor: null,
    });
    await expect(jascha().keys.rotation.commit({ newKeyId: NEW, grants: [] })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(await storedUser()).toMatchObject({ keyId: keys.keyId, keyIndex: null, previousKeyId: null });
  });

  it('swaps the key, the slots and the index together, and keeps the old key as the previous one', async () => {
    const rows = await seedBoard();
    await begin();
    await resealEverything(rows);
    await jascha().keys.rotation.commit({ newKeyId: NEW, grants: [] });
    expect(await storedUser()).toMatchObject({
      keyId: NEW,
      keySlots: newSlots,
      keyIndex: index,
      previousKeyId: keys.keyId,
      rotation: null,
    });
    expect(await jascha().keys.get()).toEqual({
      keyId: NEW,
      slots: newSlots,
      previousKeyId: keys.keyId,
      index,
      rotation: null,
    });
    expect(await jascha().me()).toMatchObject({ keyId: NEW });
    await begin({ keyId: NEW, newKeyId: '2222222222222222' });
    expect((await storedUser()).previousKeyId).toBe(keys.keyId);
  });

  it('replaces the grant of a machine that was given one, and sends the others back to pending', async () => {
    const rows = await seedBoard();
    const laptop = await grantedMachine('laptop');
    const desktop = await grantedMachine('desktop');
    const waiting = await machine('waiting');
    await waiting('request-key', { body: { publicKey: (await generateMachineKey()).publicKey } });
    await begin();
    await resealEverything(rows);
    await jascha().keys.rotation.commit({
      newKeyId: NEW,
      grants: [
        await newGrant('laptop', laptop.publicKey),
        await newGrant('desktop', (await generateMachineKey()).publicKey),
      ],
    });

    expect((await laptop.call('get-key')).json.result).toMatchObject({
      state: 'granted',
      keyId: NEW,
      rotated: true,
      index,
    });
    expect(await stored('laptop')).toMatchObject({ keyState: 'granted', keyGrantedKeyId: NEW });
    expect((await desktop.call('get-key')).json.result).toEqual({ state: 'pending', keyId: NEW, index, rotated: true });
    expect(await stored('desktop')).toMatchObject({
      keyState: 'pending',
      keyGrant: null,
      keyRecord: null,
      keyGrantedKeyId: null,
    });
    expect(await stored('waiting')).toMatchObject({ keyState: 'pending', keyGrant: null });
  });

  it('drops the grant a machine still held for the old key while its new request waited', async () => {
    const rows = await seedBoard();
    const laptop = await grantedMachine('laptop');
    await laptop.call('request-key', { body: { publicKey: (await generateMachineKey()).publicKey } });
    expect(await stored('laptop')).toMatchObject({ keyState: 'pending', keyGrant: expect.stringMatching(/^abg1\./) });
    await begin();
    await resealEverything(rows);
    await jascha().keys.rotation.commit({ newKeyId: NEW, grants: [await newGrant('laptop', laptop.publicKey)] });
    expect(await stored('laptop')).toMatchObject({
      keyState: 'pending',
      keyGrant: null,
      keyRecord: null,
      keyGrantedKeyId: null,
    });
  });

  it('ends the machine streams of the user, and no one else’s', async () => {
    const rows = await seedBoard();
    const changes = new Changes();
    const mine = vi.fn();
    const theirs = vi.fn();
    changes.onEnd(OWNER, mine);
    changes.onEnd('carol', theirs);
    const client = caller(db, OWNER, changes);
    await client.keys.rotation.begin({ keyId: keys.keyId, newKeyId: NEW, slots: newSlots, index });
    await resealEverything(rows);
    expect(mine).not.toHaveBeenCalled();
    await client.keys.rotation.commit({ newKeyId: NEW, grants: [] });
    expect(mine).toHaveBeenCalledTimes(1);
    expect(theirs).not.toHaveBeenCalled();
  });

  it('refuses a grant that is not of its shape', async () => {
    await begin();
    await expect(
      jascha().keys.rotation.commit({
        newKeyId: NEW,
        grants: [{ name: 'laptop', publicKey: 'abq1.short', grant: 'abg1.short' }],
      }),
    ).rejects.toThrow();
  });
});

describe('what a machine is told after a rotation', () => {
  async function rotated() {
    const rows = await seedBoard();
    await begin();
    await resealEverything(rows);
    await jascha().keys.rotation.commit({ newKeyId: NEW, grants: [] });
  }

  it('is refused by a client that does not know the index, which would derive the wrong blind-index key', async () => {
    const laptop = await machine('laptop');
    await rotated();
    const answer = await laptop('get-key');
    expect(answer.status).toBe(422);
    expect(answer.json.error).toMatch(/update the CLI/);
  });

  it('carries no new field on a board that never rotated, whatever the client knows', async () => {
    const current = await machine('current', 'key.rotation');
    expect((await current('get-key')).json.result).toEqual({ state: 'none', keyId: keys.keyId });
  });

  it('says a machine without a key that the board was rotated', async () => {
    const laptop = await machine('laptop', 'key.rotation');
    await rotated();
    expect((await laptop('get-key')).json.result).toEqual({ state: 'none', keyId: NEW, index, rotated: true });
  });
});

describe('setting up a board an import brings in', () => {
  it('stores the index seed with the slots, and refuses plain text', async () => {
    await caller(db, 'carol').keys.setup({ keyId: NEW, slots: newSlots, index });
    expect((await caller(db, 'carol').keys.get())?.index).toBe(index);
    await expect(caller(db, 'dave').keys.setup({ keyId: NEW, slots: newSlots, index: 'plain' })).rejects.toThrow();
  });
});

describe('a write racing the beginning of a rotation', () => {
  const gate = () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  };

  async function waitForBlocked(count: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { rows } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`fewer than ${count} statements are waiting for a lock`);
  }

  it('makes begin wait for a write that already passed the guard, so the write lands before the re-seal starts', async () => {
    await jascha().machines.issue({ name: 'blocker' });
    const release = gate();
    const locked = gate();
    const holder = asOwner(db, OWNER, async (tx) => {
      await tx.select().from(machines).where(eq(machines.name, 'blocker')).for('update');
      locked.open();
      await release.opened;
    });
    await locked.opened;
    const finished: string[] = [];
    const write = jascha()
      .machines.issue({ name: 'blocker' })
      .then(() => finished.push('write'));
    await waitForBlocked(1);
    const starting = begin().then(() => finished.push('begin'));
    await waitForBlocked(2);
    expect(finished).toEqual([]);
    release.open();
    await Promise.all([holder, write, starting]);
    expect(finished).toEqual(['write', 'begin']);
    expect((await storedUser()).rotation).not.toBeNull();
  });

  it('refuses a write that starts while begin holds the row, once begin commits, and stores nothing', async () => {
    const release = gate();
    const began = gate();
    const beginning = asOwner(db, OWNER, async (tx) => {
      await beginRotation(tx, { keyId: keys.keyId, newKeyId: NEW, slots: newSlots, index });
      began.open();
      await release.opened;
    });
    await began.opened;
    const late = jascha().machines.issue({ name: 'late' });
    const outcome = expect(late).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: KEY_ROTATION_REFUSAL });
    await waitForBlocked(1);
    release.open();
    await beginning;
    await outcome;
    expect(await admin.select().from(machines)).toHaveLength(0);
  });
});
