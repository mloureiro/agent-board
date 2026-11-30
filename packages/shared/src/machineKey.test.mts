import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CryptoError, generateDataKey, deriveKeys, indexSeedOf, open, seal, toBase64Url } from './crypto.mts';
import {
  indexSeedText,
  keyIndexBinding,
  machineKeyRecordBinding,
  machineKeyRecordJson,
  parseIndexSeed,
  parseMachineKeyRecord,
} from './sealing.mts';
import {
  decodeMachinePrivateKey,
  encodeMachinePrivateKey,
  generateMachineKey,
  isMachineGrant,
  isMachinePublicKey,
  isMachinePublicKeyOnCurve,
  machineKeyFingerprint,
  publicKeyOf,
  unwrapForMachine,
  wrapForMachine,
} from './machineKey.mts';

const GENERATOR = 'abq1.BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU';
const GENERATOR_FINGERPRINT = 'Y4TA-YBXY-WDMT-PTQP';

const isCryptoError = (error: unknown): boolean => error instanceof CryptoError;

async function granted() {
  const dataKey = generateDataKey();
  const { keyId } = await deriveKeys(dataKey, 'alice');
  const machineKey = await generateMachineKey();
  const context = { owner: 'alice', machine: 'laptop', keyId };
  const grant = await wrapForMachine({ ...context, dataKey, publicKey: machineKey.publicKey });
  return { dataKey, machineKey, context, grant };
}

function withPoint(edit: (point: Buffer) => void): string {
  const point = Buffer.from(GENERATOR.slice('abq1.'.length), 'base64url');
  edit(point);
  return 'abq1.' + point.toString('base64url');
}

test('a grant opens for the machine it was made for and for nobody else', async () => {
  const { dataKey, machineKey, context, grant } = await granted();
  assert.ok(isMachineGrant(grant));
  assert.deepEqual(await unwrapForMachine({ ...context, privateKey: machineKey.privateKey, grant }), dataKey);

  const other = await generateMachineKey();
  await assert.rejects(unwrapForMachine({ ...context, privateKey: other.privateKey, grant }), isCryptoError);
  await assert.rejects(
    unwrapForMachine({ ...context, owner: 'bob', privateKey: machineKey.privateKey, grant }),
    isCryptoError,
  );
  await assert.rejects(
    unwrapForMachine({ ...context, machine: 'server', privateKey: machineKey.privateKey, grant }),
    isCryptoError,
  );
  await assert.rejects(
    unwrapForMachine({ ...context, keyId: '0000000000000000', privateKey: machineKey.privateKey, grant }),
    isCryptoError,
  );
});

test('a grant refuses a damaged or foreign value', async () => {
  const { machineKey, context, grant } = await granted();
  const bytes = Buffer.from(grant.slice('abg1.'.length), 'base64url');
  bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 1, bytes.length - 1);
  const damaged = 'abg1.' + bytes.toString('base64url');
  assert.ok(isMachineGrant(damaged));
  await assert.rejects(
    unwrapForMachine({ ...context, privateKey: machineKey.privateKey, grant: damaged }),
    isCryptoError,
  );
  await assert.rejects(
    unwrapForMachine({ ...context, privateKey: machineKey.privateKey, grant: 'abw1.AAAA' }),
    isCryptoError,
  );
  assert.equal(isMachineGrant('abg1.AAAA'), false);
});

test('a grant names the key it wraps: a lying key id is refused even when the grant opens', async () => {
  const dataKey = generateDataKey();
  const machineKey = await generateMachineKey();
  const context = { owner: 'alice', machine: 'laptop', keyId: '0000000000000000' };
  const grant = await wrapForMachine({ ...context, dataKey, publicKey: machineKey.publicKey });
  await assert.rejects(unwrapForMachine({ ...context, privateKey: machineKey.privateKey, grant }), isCryptoError);
});

test('a private key round-trips through its text and yields its public key', async () => {
  const machineKey = await generateMachineKey();
  const text = encodeMachinePrivateKey(machineKey.privateKey);
  assert.ok(text.startsWith('abp1_'));
  assert.deepEqual(decodeMachinePrivateKey(text), machineKey.privateKey);
  assert.equal(await publicKeyOf(machineKey.privateKey), machineKey.publicKey);
  assert.throws(() => decodeMachinePrivateKey('abk1_AAAA'), isCryptoError);
  assert.throws(() => decodeMachinePrivateKey('abp1_'), isCryptoError);
  await assert.rejects(publicKeyOf(new Uint8Array(138)), isCryptoError);
});

test('two machines never get the same key', async () => {
  const [a, b] = [await generateMachineKey(), await generateMachineKey()];
  assert.notEqual(a.publicKey, b.publicKey);
  assert.notEqual(await machineKeyFingerprint(a.publicKey), await machineKeyFingerprint(b.publicKey));
});

test('the fingerprint is stable for a fixed key and differs for another', async () => {
  assert.equal(await machineKeyFingerprint(GENERATOR), GENERATOR_FINGERPRINT);
  const other = withPoint((point) => {
    point.writeUInt8(point.readUInt8(64) ^ 1, 64);
  });
  assert.notEqual(await machineKeyFingerprint(other), GENERATOR_FINGERPRINT);
  assert.match(await machineKeyFingerprint(other), /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
});

test('a malformed public key is refused by the check, the fingerprint and the wrap', async () => {
  const dataKey = generateDataKey();
  const context = { owner: 'alice', machine: 'laptop', keyId: '0000000000000000', dataKey };
  const malformed = [
    GENERATOR.replace('abq1.', 'abq2.'),
    GENERATOR.slice(0, -4),
    GENERATOR + 'AA',
    withPoint((point) => {
      point[0] = 0x03;
    }),
    'abq1.' + toBase64Url(new Uint8Array(65)),
    GENERATOR + '=',
  ];
  for (const publicKey of malformed) {
    assert.equal(isMachinePublicKey(publicKey), false, publicKey);
    await assert.rejects(machineKeyFingerprint(publicKey), isCryptoError);
    await assert.rejects(wrapForMachine({ ...context, publicKey }), isCryptoError);
  }
});

test('a point that is not on the curve is refused when a key is wrapped to it', async () => {
  const offCurve = withPoint((point) => {
    point.writeUInt8(point.readUInt8(64) ^ 1, 64);
  });
  assert.ok(isMachinePublicKey(offCurve));
  assert.equal(await isMachinePublicKeyOnCurve(offCurve), false);
  assert.equal(await isMachinePublicKeyOnCurve(GENERATOR), true);
  assert.equal(await isMachinePublicKeyOnCurve('abq1.short'), false);
  await assert.rejects(
    wrapForMachine({
      owner: 'alice',
      machine: 'laptop',
      keyId: '0000000000000000',
      dataKey: generateDataKey(),
      publicKey: offCurve,
    }),
    isCryptoError,
  );
});

test('a data key of the wrong length is not wrapped', async () => {
  const { publicKey } = await generateMachineKey();
  await assert.rejects(
    wrapForMachine({
      owner: 'alice',
      machine: 'laptop',
      keyId: '0000000000000000',
      dataKey: new Uint8Array(16),
      publicKey,
    }),
    isCryptoError,
  );
});

test('a key record opens only under its own machine and field, and holds only a valid public key', async () => {
  const keys = await deriveKeys(generateDataKey(), 'alice');
  const wire = await seal(keys, 'machine.key', 'machine:laptop', machineKeyRecordJson(GENERATOR));
  assert.equal(
    parseMachineKeyRecord(await open(keys, 'machine.key', machineKeyRecordBinding('laptop').context, wire)),
    GENERATOR,
  );
  assert.equal(machineKeyRecordBinding('laptop').field, 'machine.key');
  await assert.rejects(open(keys, 'machine.key', machineKeyRecordBinding('server').context, wire), isCryptoError);
  await assert.rejects(open(keys, 'machine.feeds', machineKeyRecordBinding('laptop').context, wire), isCryptoError);

  assert.equal(parseMachineKeyRecord('not json'), undefined);
  assert.equal(parseMachineKeyRecord('{"publicKey":"abq1.AAAA"}'), undefined);
  assert.equal(parseMachineKeyRecord('{}'), undefined);
});

test('an index seed envelope round-trips and only 32 bytes parse as a seed', async () => {
  const keys = await deriveKeys(generateDataKey(), 'alice');
  const seed = await indexSeedOf(generateDataKey());
  const binding = keyIndexBinding();
  const wire = await seal(keys, binding.field, binding.context, indexSeedText(seed));
  assert.deepEqual(parseIndexSeed(await open(keys, binding.field, binding.context, wire)), seed);
  assert.equal(parseIndexSeed(toBase64Url(new Uint8Array(31))), undefined);
  assert.equal(parseIndexSeed('***'), undefined);
});
