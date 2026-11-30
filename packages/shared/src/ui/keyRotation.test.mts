import {
  agentBinding,
  deriveKeys,
  exportHeaderLine,
  generateMachineKey,
  iconBinding,
  indexSeedOf,
  indexSeedText,
  inputBinding,
  isEnvelope,
  keyIndexBinding,
  labelsBinding,
  linkRulesBinding,
  machineCatalogBinding,
  machineDirsBinding,
  machineFeedsBinding,
  machineKeyRecordBinding,
  machineKeyRecordJson,
  machineUsageBinding,
  newTaskId,
  noteBinding,
  open,
  parseExportHeader,
  parseIndexSeed,
  parseStoredKeys,
  prBinding,
  SEALED_ROW_COLUMNS,
  sharedAgentsBinding,
  titleBinding,
  titleRulesBinding,
  transcriptBinding,
  unwrapForMachine,
  watchesBinding,
  workdirBinding,
  type Binding,
  type ExportHeader,
  type KeySlot,
  type Keys,
  type RowRef,
} from '../index.mts';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { testArgon2id } from './argon2idForTests.mts';
import {
  beginRotation,
  carryIndexEnvelope,
  isRotationLockHeld,
  resumeRotation,
  ROTATION_ROW_KEYS,
  ROTATION_TABLES,
  runRotation,
  type RotationDeps,
  type RotationLock,
} from './keyRotation.mts';
import { createUnlocker } from './keySlots.mts';
import type { BoardTransport } from './plainBoard.mts';
import { openerFor } from './responses.mts';
import { sealerFor } from './requests.mts';

const unlocker = createUnlocker(testArgon2id);
const FAST = { m: 8192, t: 1, p: 1 };
const OWNER = 'jascha';
const OLD_PASSPHRASE = 'correct horse battery staple';
const NEW_PASSPHRASE = 'a different long passphrase';
const PAGE = 2;

type Row = Record<string, unknown>;

const ranOnce: RotationLock = async (run) => ({ held: true, value: await run() });

interface Fixture {
  oldKeys: Keys;
  slots: KeySlot[];
  oldDataKey: Uint8Array;
  tables: Record<string, Row[]>;
  envy: { privateKey: Uint8Array; publicKey: string };
  clearBlind: { task: string; machine: string };
}

let fixture: Fixture;

async function buildFixture(): Promise<Fixture> {
  const created = await unlocker.createKeySetup({ owner: OWNER, passphrase: OLD_PASSPHRASE, kdf: FAST });
  const oldKeys = created.keys;
  const oldDataKey = await unlocker.openDataKey(created.setup.slots, {
    kind: 'passphrase',
    passphrase: OLD_PASSPHRASE,
  });
  const seal = sealerFor(oldKeys);
  const envy = await generateMachineKey();
  const lust = await generateMachineKey();
  const wrath = await generateMachineKey();
  const blind = 'abi1.' + 'A'.repeat(43);

  const taskId = newTaskId();
  const taskRef: RowRef = {
    kind: 'task',
    id: taskId,
    createdBy: 'user',
    scheduleId: null,
    agent: 'coder',
    forkOf: null,
  };
  const plainTaskId = newTaskId();
  const plainRef: RowRef = {
    kind: 'task',
    id: plainTaskId,
    createdBy: 'user',
    scheduleId: null,
    agent: null,
    forkOf: null,
  };
  const scheduleId = newTaskId();
  const scheduleRef: RowRef = { kind: 'schedule', id: scheduleId, agent: 'coder' };
  const runId = 'run-' + newTaskId();

  const note = async (
    author: 'user' | 'agent',
    kind: 'comment' | 'question',
    id: string,
    forTask: string,
  ): Promise<Row> => {
    const column = (field: 'note.body' | 'note.preview' | 'note.suggestion' | 'note.questions' | 'note.answers') =>
      seal(noteBinding(field, forTask, author, kind), `${field} of ${id}`);
    return {
      id,
      taskId: forTask,
      author,
      kind,
      body: await column('note.body'),
      preview: await column('note.preview'),
      suggestion: await column('note.suggestion'),
      questions: await column('note.questions'),
      answers: await column('note.answers'),
    };
  };

  const machineRow = async (name: string, record: string | null, publicKey: string | null, state: string | null) => ({
    name,
    dirs: await seal(machineDirsBinding(name), `dirs of ${name}`),
    catalog: await seal(machineCatalogBinding(name), `catalog of ${name}`),
    usage: await seal(machineUsageBinding(name), `usage of ${name}`),
    feeds: await seal(machineFeedsBinding(name), `feeds of ${name}`),
    dirsIndex: blind,
    keyPublic: publicKey,
    keyState: state,
    keyRequestedAt: publicKey === null ? null : '2026-11-29T10:00:00.000Z',
    keyGrant: null,
    keyRecord: record === null ? null : await seal(machineKeyRecordBinding(name), record),
    keyGrantedKeyId: null,
  });

  const tables: Record<string, Row[]> = {
    task: [
      {
        id: taskId,
        createdBy: 'user',
        scheduleId: null,
        forkOf: null,
        title: await seal(titleBinding(taskRef), 'a title'),
        input: await seal(inputBinding(taskRef), 'an input'),
        workdir: await seal(workdirBinding(taskRef), '/home/a'),
        homeWorkdir: await seal(workdirBinding(taskRef), '/home/b'),
        agent: await seal(agentBinding(taskRef), 'coder'),
        icon: await seal(iconBinding(taskRef), '🔥'),
        labels: await seal(labelsBinding(taskRef), '["one"]'),
        watches: await seal(watchesBinding(taskId), '{"watches":[],"pendingEvents":0}'),
        dedupeKey: blind,
        status: 'todo',
      },
      {
        id: plainTaskId,
        createdBy: 'user',
        scheduleId: null,
        forkOf: null,
        agent: null,
        title: await seal(titleBinding(plainRef), 'plain'),
        input: await seal(inputBinding(plainRef), 'plain input'),
        workdir: null,
        icon: null,
      },
    ],
    schedule: [
      {
        id: scheduleId,
        agent: await seal(agentBinding(scheduleRef), 'coder'),
        title: await seal(titleBinding(scheduleRef), 'sched'),
        input: await seal(inputBinding(scheduleRef), 'sched input'),
        workdir: await seal(workdirBinding(scheduleRef), '/home/c'),
        icon: await seal(iconBinding(scheduleRef), '🔥'),
        labels: await seal(labelsBinding(scheduleRef), '["two"]'),
      },
    ],
    note: [
      await note('user', 'comment', newTaskId(), taskId),
      await note('agent', 'question', newTaskId(), taskId),
      await note('user', 'comment', newTaskId(), plainTaskId),
      {
        id: newTaskId(),
        taskId,
        author: 'server',
        kind: 'event',
        body: 'The run ended.',
        preview: null,
        suggestion: null,
        questions: null,
        answers: null,
      },
    ],
    task_pr: [
      { id: newTaskId(), taskId, pr: await seal(prBinding(taskId), 'https://example.test/pr/1'), headIndex: blind },
    ],
    machine: [
      await machineRow('envy', machineKeyRecordJson(envy.publicKey), envy.publicKey, 'granted'),
      await machineRow('lust', machineKeyRecordJson(wrath.publicKey), lust.publicKey, 'granted'),
      await machineRow('wrath', null, wrath.publicKey, 'pending'),
    ],
    shared_agents: [{ version: 1, document: await seal(sharedAgentsBinding(1), '{"agents":{}}') }],
    link_rules: [{ version: 1, document: await seal(linkRulesBinding(1), '{"rules":[]}') }],
    title_rules: [{ version: 1, document: await seal(titleRulesBinding(1), '{"rules":[]}') }],
    transcript_run: [{ id: runId, taskId }],
    transcript_event: await Promise.all(
      [0, 1, 2, 3, 4].map(async (seq) => ({
        runId,
        seq,
        data: await seal(transcriptBinding('tr.data', taskId, runId, seq), `data ${seq}`),
        output: seq % 2 === 0 ? await seal(transcriptBinding('tr.output', taskId, runId, seq), `output ${seq}`) : null,
      })),
    ),
  };
  return {
    oldKeys,
    slots: created.setup.slots,
    oldDataKey,
    tables,
    envy,
    clearBlind: { task: blind, machine: blind },
  };
}

interface Rotation {
  newKeyId: string;
  slots: KeySlot[];
  index: string;
  done: string[];
  cursor: { table: string; after: string } | null;
}

/** A board that holds rows, answers the calls a rotation makes and refuses what the real one refuses. */
class FakeBoard {
  readonly rows: Record<string, Row[]>;
  keyId: string;
  slots: KeySlot[];
  index: string | null = null;
  rotation: Rotation | null = null;
  committed: { newKeyId: string; grants: { name: string; publicKey: string; grant: string }[] } | undefined;
  writes = new Map<string, number>();
  resealCalls = 0;
  afterReseal: ((call: number) => void) | undefined;
  failAfterApplyOn: number | undefined;

  constructor(source: Fixture) {
    this.rows = structuredClone(source.tables);
    this.keyId = source.oldKeys.keyId;
    this.slots = source.slots;
  }

  transport(): BoardTransport {
    const query = async (path: string, input: unknown): Promise<unknown> => {
      switch (path) {
        case 'keys.get':
          return {
            keyId: this.keyId,
            slots: this.slots,
            previousKeyId: null,
            index: this.index,
            rotation:
              this.rotation === null
                ? null
                : {
                    newKeyId: this.rotation.newKeyId,
                    startedAt: '2026-11-30T10:00:00.000Z',
                    slots: this.rotation.slots,
                    done: this.rotation.done,
                    cursor: this.rotation.cursor,
                  },
          };
        case 'account.summary':
          return {
            running: 0,
            tasks: this.rows['task']!.length,
            schedules: this.rows['schedule']!.length,
            machines: this.rows['machine']!.length,
            titleRules: this.rows['title_rules']!.length,
            notes: this.rows['note']!.length,
            taskPrs: this.rows['task_pr']!.length,
            sharedAgents: this.rows['shared_agents']!.length,
            linkRules: this.rows['link_rules']!.length,
            transcriptRuns: this.rows['transcript_run']!.length,
            transcriptEvents: this.rows['transcript_event']!.length,
          };
        case 'account.export': {
          const { table, cursor } = input as { table: string; cursor: string | null };
          const all = this.rows[table]!;
          const from = cursor === null ? 0 : Number(cursor);
          const rows = structuredClone(all.slice(from, from + PAGE));
          return { rows, next: from + PAGE < all.length ? String(from + PAGE) : null };
        }
        case 'machines.list':
          return this.rows['machine']!.map((row) => ({
            name: row['name'],
            revokedAt: null,
            key:
              row['keyState'] === null
                ? null
                : {
                    state: row['keyState'],
                    publicKey: row['keyPublic'],
                    requestedAt: row['keyRequestedAt'],
                    record: row['keyRecord'],
                  },
          }));
        default:
          throw new Error(`unexpected query ${path}`);
      }
    };
    const mutate = async (path: string, input: unknown): Promise<unknown> => {
      switch (path) {
        case 'keys.rotation.begin': {
          const body = input as { keyId: string; newKeyId: string; slots: KeySlot[]; index: string };
          assert.equal(body.keyId, this.keyId);
          assert.ok(isEnvelope(body.index));
          this.rotation = { newKeyId: body.newKeyId, slots: body.slots, index: body.index, done: [], cursor: null };
          return undefined;
        }
        case 'keys.rotation.reseal':
          return this.reseal(input as Parameters<FakeBoard['reseal']>[0]);
        case 'keys.rotation.commit': {
          const body = input as NonNullable<FakeBoard['committed']>;
          const missing = ROTATION_TABLES.filter((table) => !this.rotation!.done.includes(table));
          if (missing.length > 0) throw new Error(`not every table is re-sealed: ${missing.join(', ')}`);
          this.keyId = body.newKeyId;
          this.slots = this.rotation!.slots;
          this.index = this.rotation!.index;
          this.rotation = null;
          this.committed = body;
          return undefined;
        }
        default:
          throw new Error(`unexpected mutation ${path}`);
      }
    };
    return { query, mutate } as unknown as BoardTransport;
  }

  private reseal(input: { newKeyId: string; table: string; rows: Row[]; cursor: string | null }) {
    const rotation = this.rotation!;
    assert.equal(input.newKeyId, rotation.newKeyId);
    const sealedColumns = SEALED_ROW_COLUMNS[input.table as keyof typeof SEALED_ROW_COLUMNS];
    const keyColumns = ROTATION_ROW_KEYS[input.table as keyof typeof ROTATION_ROW_KEYS];
    for (const row of input.rows)
      for (const [column, value] of Object.entries(row)) {
        if (keyColumns.includes(column)) continue;
        assert.ok(sealedColumns.includes(column), `${input.table}.${column} is not a sealed column`);
        assert.ok(typeof value === 'string' && isEnvelope(value), `${input.table}.${column} is not an envelope`);
      }
    this.resealCalls += 1;
    let updated = 0;
    for (const row of input.rows) {
      const target = this.rows[input.table]!.find((stored) =>
        keyColumns.every((column) => stored[column] === row[column]),
      );
      if (target === undefined) continue;
      for (const column of Object.keys(row)) {
        if (keyColumns.includes(column)) continue;
        target[column] = row[column];
        const id = `${input.table}.${keyColumns.map((key) => String(row[key])).join('/')}.${column}`;
        this.writes.set(id, (this.writes.get(id) ?? 0) + 1);
      }
      updated += 1;
    }
    if (this.failAfterApplyOn === this.resealCalls) throw new Error('the connection dropped');
    if (input.cursor === null) rotation.done.push(input.table);
    rotation.cursor = input.cursor === null ? null : { table: input.table, after: input.cursor };
    this.afterReseal?.(this.resealCalls);
    return { updated, skipped: input.rows.length - updated };
  }
}

const depsFor = (board: FakeBoard): RotationDeps => ({ transport: board.transport(), unlocker, owner: OWNER });

const begin = async (board: FakeBoard) =>
  beginRotation(depsFor(board), {
    stored: parseStoredKeys(await board.transport().query('keys.get', undefined)),
    currentPassphrase: OLD_PASSPHRASE,
    newPassphrase: NEW_PASSPHRASE,
    kdf: FAST,
  });

const sealedValues = (board: FakeBoard): { table: string; id: string; column: string; value: string }[] =>
  ROTATION_TABLES.flatMap((table) =>
    board.rows[table]!.flatMap((row) =>
      SEALED_ROW_COLUMNS[table]
        .filter((column) => typeof row[column] === 'string' && row['author'] !== 'server')
        .map((column) => ({
          table,
          id: ROTATION_ROW_KEYS[table].map((key) => String(row[key])).join('/'),
          column,
          value: row[column] as string,
        })),
    ),
  );

before(async () => {
  fixture = await buildFixture();
});

describe('the rotation driver', () => {
  it('re-seals every sealed column under the new key only and carries the blind indexes untouched', async () => {
    const board = new FakeBoard(fixture);
    const before = sealedValues(board);
    const session = await begin(board);
    const outcome = await runRotation(depsFor(board), session, { lock: ranOnce });
    assert.equal(outcome.status, 'done');

    const openOld = openerFor(fixture.oldKeys);
    const openNew = openerFor(session.newKeys);
    const after = sealedValues(board);
    assert.equal(after.length, before.length);
    const filled = new Set(after.map(({ table, column }) => `${table}.${column}`));
    for (const table of ROTATION_TABLES)
      for (const column of SEALED_ROW_COLUMNS[table])
        assert.ok(filled.has(`${table}.${column}`), `${table}.${column} is not covered by the fixture`);
    for (const [index, { table, column, value }] of after.entries()) {
      const was = before[index]!.value;
      assert.notEqual(value, was, `${table}.${column} was not re-sealed`);
      assert.ok(isEnvelope(value));
    }

    const task = board.rows['task']![0]!;
    const ref: RowRef = {
      kind: 'task',
      id: task['id'] as string,
      createdBy: 'user',
      scheduleId: null,
      agent: 'coder',
      forkOf: null,
    };
    assert.equal(await openNew(titleBinding(ref), task['title'] as string), 'a title');
    assert.equal(await openOld(titleBinding(ref), task['title'] as string), undefined);
    assert.equal(await openNew(inputBinding(ref), task['input'] as string), 'an input');
    const event = board.rows['transcript_event']![4]!;
    const taskId = task['id'] as string;
    assert.equal(
      await openNew(transcriptBinding('tr.data', taskId, event['runId'] as string, 4), event['data'] as string),
      'data 4',
    );
    assert.equal(
      await openOld(transcriptBinding('tr.data', taskId, event['runId'] as string, 4), event['data'] as string),
      undefined,
    );

    assert.equal(task['dedupeKey'], fixture.clearBlind.task);
    assert.equal(board.rows['machine']![0]!['dirsIndex'], fixture.clearBlind.machine);
    assert.equal(board.rows['task_pr']![0]!['headIndex'], fixture.clearBlind.task);
    assert.equal(board.rows['note']![3]!['body'], 'The run ended.');
    assert.equal(board.keyId, session.newKeys.keyId);
  });

  it('gives the new key to a machine whose record names its public key and to no other', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    const outcome = await runRotation(depsFor(board), session, { lock: ranOnce });
    assert.equal(outcome.status, 'done');
    assert.ok(outcome.status === 'done');
    assert.deepEqual(outcome.granted, ['envy']);
    assert.deepEqual(outcome.withoutGrant, ['lust']);
    assert.deepEqual(
      board.committed?.grants.map(({ name }) => name),
      ['envy'],
    );
    const grant = board.committed!.grants[0]!;
    assert.equal(grant.publicKey, fixture.envy.publicKey);
    const unwrapped = await unwrapForMachine({
      owner: OWNER,
      machine: 'envy',
      keyId: board.keyId,
      privateKey: fixture.envy.privateKey,
      grant: grant.grant,
    });
    assert.equal((await deriveKeys(unwrapped, OWNER)).keyId, board.keyId);
    const record = board.rows['machine']![0]!['keyRecord'] as string;
    assert.ok(await openerFor(session.newKeys)(machineKeyRecordBinding('envy'), record));
    assert.equal(await openerFor(fixture.oldKeys)(machineKeyRecordBinding('envy'), record), undefined);
  });

  it('keeps the blind-index seed, sealed under the new key, and a new passphrase and recovery key', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    assert.ok(session.recoveryKey !== null);
    await runRotation(depsFor(board), session, { lock: ranOnce });
    const stored = parseStoredKeys(await board.transport().query('keys.get', undefined));
    assert.equal(stored.rotation, null);
    const seed = parseIndexSeed(await open(session.newKeys, 'key.index', 'index', stored.index!));
    assert.deepEqual(seed, await indexSeedOf(fixture.oldDataKey));
    assert.equal(indexSeedText(seed!), indexSeedText(await indexSeedOf(fixture.oldDataKey)));
    const unlocked = await unlocker.unlockKeys({
      owner: OWNER,
      stored: { keyId: stored.keyId, slots: stored.slots },
      secret: { kind: 'recovery', recoveryKey: session.recoveryKey },
    });
    assert.equal(unlocked.keyId, session.newKeys.keyId);
    await assert.rejects(
      unlocker.unlockKeys({
        owner: OWNER,
        stored: { keyId: stored.keyId, slots: stored.slots },
        secret: { kind: 'passphrase', passphrase: OLD_PASSPHRASE },
      }),
    );
  });

  it('carries the seed of a board that already rotated, not one derived from the new data key', async () => {
    const board = new FakeBoard(fixture);
    const first = await begin(board);
    await runRotation(depsFor(board), first, { lock: ranOnce });
    const seedAfterFirst = await indexSeedOf(fixture.oldDataKey);

    const second = await beginRotation(depsFor(board), {
      stored: parseStoredKeys(await board.transport().query('keys.get', undefined)),
      currentPassphrase: NEW_PASSPHRASE,
      newPassphrase: 'yet another long passphrase',
      kdf: FAST,
    });
    await runRotation(depsFor(board), second, { lock: ranOnce });
    const stored = parseStoredKeys(await board.transport().query('keys.get', undefined));
    assert.deepEqual(parseIndexSeed(await open(second.newKeys, 'key.index', 'index', stored.index!)), seedAfterFirst);
  });

  it('pauses after the batch in flight and a resumed run finishes without re-sealing a row twice', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    const abort = new AbortController();
    board.afterReseal = (call) => {
      if (call === 3) abort.abort();
    };
    const paused = await runRotation(depsFor(board), session, { lock: ranOnce, signal: abort.signal });
    assert.equal(paused.status, 'paused');
    assert.equal(board.resealCalls, 3);
    assert.equal(board.committed, undefined);

    const stored = parseStoredKeys(await board.transport().query('keys.get', undefined));
    assert.ok(stored.rotation !== null);
    const resumed = await resumeRotation(depsFor(board), {
      stored: { ...stored, rotation: stored.rotation },
      oldKeys: fixture.oldKeys,
      secret: { kind: 'passphrase', passphrase: NEW_PASSPHRASE },
    });
    assert.equal(resumed.recoveryKey, null);
    const outcome = await runRotation(depsFor(board), resumed, { lock: ranOnce });
    assert.equal(outcome.status, 'done');
    for (const [id, count] of board.writes) assert.equal(count, 1, `${id} was written ${count} times`);
  });

  it('skips the rows an interrupted batch already re-sealed when the cursor was not stored', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    board.failAfterApplyOn = 2;
    await assert.rejects(runRotation(depsFor(board), session, { lock: ranOnce }), /connection dropped/);
    assert.deepEqual(board.rotation!.done, ['task']);
    assert.equal(board.writes.size > 0, true);

    const outcome = await runRotation(depsFor(board), session, { lock: ranOnce });
    assert.equal(outcome.status, 'done');
    for (const [id, count] of board.writes) assert.equal(count, 1, `${id} was written ${count} times`);
  });

  it('reports progress by table and rows, ending with the grants and the commit', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    const seen: { phase: string; table: string | null; rows: number; total: number; tablesDone: number }[] = [];
    await runRotation(depsFor(board), session, {
      lock: ranOnce,
      onProgress: ({ phase, table, rows, total, tablesDone }) => seen.push({ phase, table, rows, total, tablesDone }),
    });
    const total = ROTATION_TABLES.reduce((sum, table) => sum + board.rows[table]!.length, 0);
    assert.ok(seen.every((entry) => entry.total === total));
    const last = seen.at(-1)!;
    assert.deepEqual(last, {
      phase: 'committing',
      table: null,
      rows: total,
      total,
      tablesDone: ROTATION_TABLES.length,
    });
    assert.ok(seen.some(({ phase }) => phase === 'granting'));
    assert.deepEqual(
      seen
        .filter(({ phase, table }) => phase === 'resealing' && table === 'transcript_event')
        .map(({ rows }) => rows)
        .at(-1),
      total,
    );
  });

  it('answers busy and touches nothing when another tab holds the rotation', async () => {
    const board = new FakeBoard(fixture);
    const session = await begin(board);
    const outcome = await runRotation(depsFor(board), session, { lock: async () => ({ held: false }) });
    assert.deepEqual(outcome, { status: 'busy' });
    assert.equal(board.resealCalls, 0);
  });

  it('refuses to begin with the wrong passphrase before anything is sent', async () => {
    const board = new FakeBoard(fixture);
    await assert.rejects(
      beginRotation(depsFor(board), {
        stored: parseStoredKeys(await board.transport().query('keys.get', undefined)),
        currentPassphrase: 'not the passphrase',
        newPassphrase: NEW_PASSPHRASE,
        kdf: FAST,
      }),
      /Wrong passphrase/,
    );
    assert.equal(board.rotation, null);
  });
});

describe('the index envelope of an export', () => {
  it('is kept for the same owner and sealed again for another', async () => {
    const created = await unlocker.createKeySetup({ owner: OWNER, passphrase: OLD_PASSPHRASE, kdf: FAST });
    const dataKey = await unlocker.openDataKey(created.setup.slots, { kind: 'passphrase', passphrase: OLD_PASSPHRASE });
    const elsewhere = await deriveKeys(dataKey, 'someone-else');
    const binding: Binding = keyIndexBinding();
    const seed = indexSeedText(await indexSeedOf(dataKey));
    const envelope = await sealerFor(created.keys)(binding, seed);
    assert.equal(await carryIndexEnvelope(envelope, created.keys, created.keys), envelope);
    const moved = await carryIndexEnvelope(envelope, created.keys, elsewhere);
    assert.notEqual(moved, envelope);
    assert.equal(await openerFor(elsewhere)(binding, moved), seed);
  });

  it('is part of the export header, and a header that names no index still reads', async () => {
    const created = await unlocker.createKeySetup({ owner: OWNER, passphrase: OLD_PASSPHRASE, kdf: FAST });
    const index = await sealerFor(created.keys)(keyIndexBinding(), 'seed');
    const header: ExportHeader = {
      format: 'agent-board-export',
      version: 1,
      exportedAt: '2026-11-30T10:00:00.000Z',
      owner: OWNER,
      keyId: created.keys.keyId,
      keySlots: created.setup.slots,
      index,
      transcripts: false,
      prefs: {},
    };
    assert.equal(parseExportHeader(exportHeaderLine(header)).index, index);
    const { index: _dropped, ...without } = header;
    assert.equal(parseExportHeader(exportHeaderLine(without)).index, undefined);
    assert.throws(() => parseExportHeader(exportHeaderLine({ ...header, index: 'plain' })), /index/);
  });
});

describe('isRotationLockHeld', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const stub = (navigator: unknown): void =>
    void Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true, writable: true });
  const restore = (): void =>
    void (original === undefined
      ? Reflect.deleteProperty(globalThis, 'navigator')
      : Object.defineProperty(globalThis, 'navigator', original));

  it('is true while a lock of the rotation is held, and false for other locks or none', async () => {
    try {
      stub({ locks: { query: async () => ({ held: [{ name: 'other' }, { name: 'agent-board-key-rotation' }] }) } });
      assert.equal(await isRotationLockHeld(), true);
      stub({ locks: { query: async () => ({ held: [{ name: 'other' }] }) } });
      assert.equal(await isRotationLockHeld(), false);
      stub({ locks: { query: async () => ({ held: [] }) } });
      assert.equal(await isRotationLockHeld(), false);
    } finally {
      restore();
    }
  });

  it('is false without the Web Locks API or when the query fails', async () => {
    try {
      stub({});
      assert.equal(await isRotationLockHeld(), false);
      stub({
        locks: {
          query: async () => {
            throw new Error('denied');
          },
        },
      });
      assert.equal(await isRotationLockHeld(), false);
    } finally {
      restore();
    }
  });
});
