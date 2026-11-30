import {
  deriveKeys,
  generateDataKey,
  generateMachineKey,
  machineKeyRecordBinding,
  machineKeyRecordJson,
  seal,
  SERVER_FEATURES,
  unwrapForMachine,
  wrapDataKey,
  wrapForMachine,
} from '@agent-board/shared';
import type { Keys, KeySlot } from '@agent-board/shared';
import { UI_SERVER_FEATURES } from '@agent-board/shared/ui';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { machines } from './db/schema';
import { buildServer } from './server';
import type { MachineAnswer } from './test/client';
import { caller, testConfig, useTestDb } from './test/helpers';

const { db, admin } = useTestDb();

const dataKey = generateDataKey();
const OWNER = 'jascha';

let keys: Keys;
let app: Awaited<ReturnType<typeof buildServer>>;
beforeEach(async () => {
  app = await buildServer(testConfig, db);
  keys = await deriveKeys(dataKey, OWNER);
  const wrapped = await wrapDataKey(dataKey, generateDataKey());
  const slots: KeySlot[] = [
    { kind: 'passphrase', kdf: 'argon2id', m: 65536, t: 3, p: 1, salt: 'A'.repeat(22), wrapped },
    { kind: 'recovery', wrapped },
  ];
  await caller(db).keys.setup({ keyId: keys.keyId, slots });
});

async function machine(name: string, owner = OWNER) {
  const { token } = await caller(db, owner).machines.issue({ name });
  return async (command: string, payload: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/machine/${command}`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    return { status: res.statusCode, json: res.json() as MachineAnswer['json'] };
  };
}

async function approval(name: string, publicKey: string, owner = OWNER) {
  const grant = await wrapForMachine({ owner, machine: name, keyId: keys.keyId, dataKey, publicKey });
  const record = await seal(
    keys,
    'machine.key',
    machineKeyRecordBinding(name).context,
    machineKeyRecordJson(publicKey),
  );
  return { name, publicKey, grant, record, keyId: keys.keyId };
}

const listed = async (name: string, owner = OWNER) =>
  (await caller(db, owner).machines.list()).find((entry) => entry.name === name);
const stored = async (name: string, owner = OWNER) =>
  (
    await admin
      .select()
      .from(machines)
      .where(and(eq(machines.name, name), eq(machines.owner, owner)))
  )[0]!;

describe('a machine asks for its key', () => {
  it('is pending with its public key until the user decides, and has no grant yet', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    expect((await laptop('get-key')).json.result).toEqual({ state: 'none', keyId: keys.keyId });
    expect((await laptop('request-key', { body: { publicKey } })).json.result).toEqual({ state: 'pending' });
    expect((await laptop('get-key')).json.result).toEqual({ state: 'pending', keyId: keys.keyId });
    expect(await listed('laptop')).toMatchObject({ key: { state: 'pending', publicKey, record: null } });
  });

  it('keeps the request when the same key is sent again, and replaces it for another key', async () => {
    const laptop = await machine('laptop');
    const first = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: first.publicKey } });
    const requestedAt = (await stored('laptop')).keyRequestedAt;
    await laptop('request-key', { body: { publicKey: first.publicKey } });
    expect((await stored('laptop')).keyRequestedAt).toEqual(requestedAt);

    const second = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: second.publicKey } });
    expect((await stored('laptop')).keyPublic).toBe(second.publicKey);
  });

  it('refuses a public key that is malformed or off the curve, and stores nothing', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    const point = Buffer.from(publicKey.slice('abq1.'.length), 'base64url');
    point.writeUInt8(point.readUInt8(64) ^ 1, 64);
    const offCurve = `abq1.${point.toString('base64url')}`;
    for (const body of [{ publicKey: offCurve }, { publicKey: 'abq1.short' }, { publicKey, extra: 1 }, null, 'text'])
      expect((await laptop('request-key', { body })).status).toBe(400);
    expect((await stored('laptop')).keyState).toBeNull();
  });

  it('refuses a get-key that carries arguments', async () => {
    const laptop = await machine('laptop');
    expect((await laptop('get-key', { machine: 'other' })).status).toBe(400);
  });

  it('is advertised by both versions', async () => {
    expect(SERVER_FEATURES).toContain('machine.key-grant');
    expect(UI_SERVER_FEATURES).toContain('machines.key-grant');
  });
});

describe('the user approves or refuses', () => {
  it('stores the grant, which only the machine opens, and hands it to the machine', async () => {
    const laptop = await machine('laptop');
    const machineKey = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: machineKey.publicKey } });
    await caller(db).machines.grantKey(await approval('laptop', machineKey.publicKey));

    const answer = (await laptop('get-key')).json.result;
    expect(answer).toMatchObject({ state: 'granted', keyId: keys.keyId });
    const opened = await unwrapForMachine({
      owner: OWNER,
      machine: 'laptop',
      keyId: keys.keyId,
      privateKey: machineKey.privateKey,
      grant: answer.grant,
    });
    expect(opened).toEqual(dataKey);
    expect(await listed('laptop')).toMatchObject({ key: { state: 'granted', publicKey: machineKey.publicKey } });
    expect((await listed('laptop'))?.key?.record).toMatch(/^abe1\./);
  });

  it('refuses to grant a request that changed meanwhile', async () => {
    const laptop = await machine('laptop');
    const shown = await generateMachineKey();
    const replaced = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: shown.publicKey } });
    const approved = await approval('laptop', shown.publicKey);
    await laptop('request-key', { body: { publicKey: replaced.publicKey } });
    await expect(caller(db).machines.grantKey(approved)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await laptop('get-key')).json.result).toEqual({ state: 'pending', keyId: keys.keyId });
  });

  it('refuses a grant for a key id that is not the board’s, and one for a machine that never asked', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    await laptop('request-key', { body: { publicKey } });
    const approved = await approval('laptop', publicKey);
    await expect(caller(db).machines.grantKey({ ...approved, keyId: 'ffffffffffffffff' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await machine('desktop');
    await expect(caller(db).machines.grantKey({ ...approved, name: 'desktop' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('refuses a grant or record that is not of its shape', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    await laptop('request-key', { body: { publicKey } });
    const approved = await approval('laptop', publicKey);
    await expect(caller(db).machines.grantKey({ ...approved, grant: 'abg1.short' })).rejects.toThrow();
    await expect(caller(db).machines.grantKey({ ...approved, record: 'plain text' })).rejects.toThrow();
  });

  it('turns a request down once, and a refused request cannot be granted', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    await laptop('request-key', { body: { publicKey } });
    await caller(db).machines.rejectKey({ name: 'laptop', publicKey });
    await caller(db).machines.rejectKey({ name: 'laptop', publicKey });
    expect((await laptop('get-key')).json.result).toEqual({ state: 'rejected', keyId: keys.keyId });
    expect((await laptop('request-key', { body: { publicKey } })).json.result).toEqual({ state: 'rejected' });
    await expect(caller(db).machines.grantKey(await approval('laptop', publicKey))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(
      caller(db).machines.rejectKey({ name: 'laptop', publicKey: (await generateMachineKey()).publicKey }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps an approved grant while a new request waits, and hands out no grant until it is approved', async () => {
    const laptop = await machine('laptop');
    const first = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: first.publicKey } });
    await caller(db).machines.grantKey(await approval('laptop', first.publicKey));
    const second = await generateMachineKey();
    await laptop('request-key', { body: { publicKey: second.publicKey } });
    expect((await laptop('get-key')).json.result).toEqual({ state: 'pending', keyId: keys.keyId });
    expect(await stored('laptop')).toMatchObject({ keyState: 'pending', keyGrant: expect.stringMatching(/^abg1\./) });
    expect((await listed('laptop'))?.key?.record).toMatch(/^abe1\./);
  });

  it('answers pending for a grant that wraps another key than the board’s', async () => {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    await laptop('request-key', { body: { publicKey } });
    await caller(db).machines.grantKey(await approval('laptop', publicKey));
    await admin.update(machines).set({ keyGrantedKeyId: 'ffffffffffffffff' }).where(eq(machines.name, 'laptop'));
    expect((await laptop('get-key')).json.result).toEqual({ state: 'pending', keyId: keys.keyId });
  });
});

describe('a new token and a revocation take the key away', () => {
  async function granted(name: string) {
    const call = await machine(name);
    const { publicKey } = await generateMachineKey();
    await call('request-key', { body: { publicKey } });
    await caller(db).machines.grantKey(await approval(name, publicKey));
    return publicKey;
  }
  const none = {
    keyPublic: null,
    keyState: null,
    keyRequestedAt: null,
    keyGrant: null,
    keyRecord: null,
    keyGrantedKeyId: null,
  };

  it('clears the request, the grant and the record when the token is issued again', async () => {
    await granted('laptop');
    await caller(db).machines.issue({ name: 'laptop' });
    expect(await stored('laptop')).toMatchObject(none);
  });

  it('clears them when the machine is revoked, and refuses the old request after that', async () => {
    const publicKey = await granted('laptop');
    await caller(db).machines.revoke({ name: 'laptop' });
    expect(await stored('laptop')).toMatchObject(none);
    await expect(caller(db).machines.grantKey(await approval('laptop', publicKey))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('machines of other users', () => {
  it('never show a key to, or take a decision from, another user', async () => {
    const carols = await machine('laptop', 'carol');
    const { publicKey } = await generateMachineKey();
    await carols('request-key', { body: { publicKey } });
    const mine = await machine('laptop');

    expect((await mine('get-key')).json.result).toEqual({ state: 'none', keyId: keys.keyId });
    expect(await listed('laptop')).toMatchObject({ key: null });
    await expect(caller(db).machines.rejectKey({ name: 'laptop', publicKey })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await stored('laptop')).keyState).toBeNull();
    expect((await carols('get-key')).json.result).toMatchObject({ state: 'pending' });
  });
});

describe('export and import', () => {
  async function exportedMachine() {
    const laptop = await machine('laptop');
    const { publicKey } = await generateMachineKey();
    await laptop('request-key', { body: { publicKey } });
    await caller(db).machines.grantKey(await approval('laptop', publicKey));
    const row = (await caller(db).account.export({ table: 'machine', cursor: null })).rows[0]!;
    await admin.delete(machines);
    return row;
  }

  async function carolWithTheSameKey() {
    const wrapped = await wrapDataKey(dataKey, generateDataKey());
    await caller(db, 'carol').keys.setup({
      keyId: keys.keyId,
      slots: [
        { kind: 'passphrase', kdf: 'argon2id', m: 65536, t: 3, p: 1, salt: 'A'.repeat(22), wrapped },
        { kind: 'recovery', wrapped },
      ],
    });
    return caller(db, 'carol');
  }

  it('carries the request, the grant and the record of a machine as they are stored', async () => {
    const row = await exportedMachine();
    expect(row).toMatchObject({ keyState: 'granted', keyGrant: expect.stringMatching(/^abg1\./) });
    const carol = await carolWithTheSameKey();
    expect(await carol.account.import({ keyId: keys.keyId, table: 'machine', rows: [row] })).toMatchObject({
      inserted: 1,
      invalid: 0,
    });
    expect(await stored('laptop', 'carol')).toMatchObject({
      keyState: 'granted',
      keyPublic: row['keyPublic'],
      keyGrant: row['keyGrant'],
      keyRecord: row['keyRecord'],
      keyGrantedKeyId: keys.keyId,
    });
  });

  it('counts a row whose key columns do not belong together as invalid', async () => {
    const row = await exportedMachine();
    const carol = await carolWithTheSameKey();
    const broken = [
      { ...row, keyGrant: null },
      { ...row, keyRecord: null },
      { ...row, keyState: null },
      { ...row, keyGrant: 'abg1.short' },
      { ...row, keyPublic: 'abq1.short' },
      { ...row, keyRecord: 'plain text' },
    ];
    expect(await carol.account.import({ keyId: keys.keyId, table: 'machine', rows: broken })).toMatchObject({
      inserted: 0,
      invalid: broken.length,
    });
  });
});
