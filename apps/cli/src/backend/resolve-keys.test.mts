import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dedupeKeyIndex,
  deriveKeys,
  generateDataKey,
  generateMachineKey,
  indexSeedOf,
  indexSeedText,
  machineKeyFingerprint,
  open,
  seal,
  wrapForMachine,
} from '@agent-board/shared';
import type { MachineKeyState, WireKeyState } from '@agent-board/shared';
import { DATA_KEY, KEYS, OWNER, SERVER_API, SERVER_HAS, VERSION_ANSWER } from '../__tests__/helpers/fakes.mts';
import { keyProblemMessage, resolveKeys } from './contract-check.mts';
import type { KeyConfig, ServerIdentity } from './contract-check.mts';
import type { KeyTransport } from './machine-key.mts';
import { createSealedBackend } from './sealing.mts';
import { createWebBackend } from './web-backend.mts';

const MACHINE = await generateMachineKey();
const FINGERPRINT = await machineKeyFingerprint(MACHINE.publicKey);
const grantFor = (dataKey: Uint8Array, publicKey = MACHINE.publicKey, machine = 'box'): Promise<string> =>
  wrapForMachine({ owner: OWNER, machine, keyId: KEYS.keyId, dataKey, publicKey });
const GRANT = await grantFor(DATA_KEY);

const identity = (overrides: Partial<ServerIdentity> = {}): ServerIdentity => ({
  owner: OWNER,
  keyId: KEYS.keyId,
  api: SERVER_API,
  features: SERVER_HAS,
  ...overrides,
});

const config: KeyConfig = {
  url: 'https://board.example',
  token: 'abm_t',
  machine: 'box',
  machineKey: MACHINE.privateKey,
};

function board(...answers: WireKeyState[]) {
  const calls: string[] = [];
  const transport: KeyTransport = {
    state: async () => {
      calls.push('state');
      return answers.shift() ?? answers[0] ?? { state: 'none', keyId: KEYS.keyId };
    },
    request: async (_access, publicKey) => {
      calls.push(`request ${publicKey === MACHINE.publicKey ? 'own' : 'other'}`);
      return 'pending';
    },
  };
  return { calls, transport };
}

const answer = (state: MachineKeyState, grant?: string): WireKeyState => ({
  state,
  keyId: KEYS.keyId,
  ...(grant === undefined ? {} : { grant }),
});

test('a granted machine opens its own grant, and says so when env also holds the board data key', async () => {
  const { transport, calls } = board(answer('granted', GRANT));
  const checked = await resolveKeys(config, identity(), transport);
  assert.ok('keys' in checked && checked.via === 'grant');
  assert.equal(checked.keys.keyId, KEYS.keyId);
  assert.equal(checked.sharedKeyRedundant, false);
  assert.deepEqual(calls, ['state']);

  const withRaw = await resolveKeys(
    { ...config, dataKey: DATA_KEY },
    identity(),
    board(answer('granted', GRANT)).transport,
  );
  assert.ok('keys' in withRaw && withRaw.via === 'grant' && withRaw.sharedKeyRedundant);
  const stale = await resolveKeys(
    { ...config, dataKey: generateDataKey() },
    identity(),
    board(answer('granted', GRANT)).transport,
  );
  assert.ok('keys' in stale && stale.via === 'grant' && !stale.sharedKeyRedundant);
});

test('a pending request falls back to the shared data key, and fails with the fingerprint without one', async () => {
  const withRaw = await resolveKeys({ ...config, dataKey: DATA_KEY }, identity(), board(answer('pending')).transport);
  assert.ok('keys' in withRaw && withRaw.via === 'data-key');
  assert.deepEqual(withRaw.skipped, { problem: 'key-waiting', state: 'pending', fingerprint: FINGERPRINT });

  const alone = await resolveKeys(config, identity(), board(answer('pending')).transport);
  assert.deepEqual(alone, { problem: 'key-waiting', state: 'pending', fingerprint: FINGERPRINT });
  assert.equal(
    keyProblemMessage(alone as Parameters<typeof keyProblemMessage>[0]),
    `this machine is waiting for its key: approve ${FINGERPRINT} in Settings › Machines`,
  );
});

test('a rejected request is named, and a grant for another key pair does not open', async () => {
  const rejected = await resolveKeys(config, identity(), board(answer('rejected')).transport);
  assert.deepEqual(rejected, { problem: 'key-waiting', state: 'rejected', fingerprint: FINGERPRINT });
  assert.match(
    keyProblemMessage(rejected as Parameters<typeof keyProblemMessage>[0]),
    new RegExp(`${FINGERPRINT} was rejected in Settings › Machines: run "board key enrol --force"`),
  );
  const other = await generateMachineKey();
  const foreign = await resolveKeys(
    config,
    identity(),
    board(answer('granted', await grantFor(DATA_KEY, other.publicKey))).transport,
  );
  assert.deepEqual(foreign, { problem: 'grant-unreadable', fingerprint: FINGERPRINT });
  const renamed = await resolveKeys(
    { ...config, machine: 'other' },
    identity(),
    board(answer('granted', GRANT)).transport,
  );
  assert.equal('problem' in renamed && renamed.problem, 'grant-unreadable');
});

test('a machine the board has not heard of asks for its key, then reads the answer', async () => {
  const { transport, calls } = board(answer('none'), answer('pending'));
  const checked = await resolveKeys(config, identity(), transport);
  assert.deepEqual(calls, ['state', 'request own', 'state']);
  assert.equal('problem' in checked && checked.problem, 'key-waiting');

  const reading = board(answer('none'));
  const only = await resolveKeys(config, identity(), reading.transport, { requestWhenNone: false });
  assert.deepEqual(reading.calls, ['state']);
  assert.deepEqual(only, { problem: 'key-waiting', state: 'none', fingerprint: FINGERPRINT });
});

test('a server that cannot grant leaves a machine with a shared key on it, and a machine with only its own key without one', async () => {
  const noGrants = identity({
    features: new Set([...SERVER_HAS].filter((feature) => feature !== 'machine.key-grant')),
  });
  const { transport, calls } = board();
  const withRaw = await resolveKeys({ ...config, dataKey: DATA_KEY }, noGrants, transport);
  assert.ok('keys' in withRaw && withRaw.via === 'data-key' && withRaw.skipped === undefined);
  const alone = await resolveKeys(config, noGrants, transport);
  assert.deepEqual(alone, { problem: 'no-key-grants' });
  assert.deepEqual(calls, [], 'a server without the feature is not asked');
});

test('a machine that holds only the shared key behaves as before, and a board without a key is named first', async () => {
  const raw = await resolveKeys(
    { url: 'https://board.example', token: 't', dataKey: DATA_KEY },
    identity(),
    board().transport,
  );
  assert.ok('keys' in raw && raw.via === 'data-key');
  const wrong = await resolveKeys(
    { url: 'https://board.example', token: 't', dataKey: generateDataKey() },
    identity(),
    board().transport,
  );
  assert.equal('problem' in wrong && wrong.problem, 'different-key');
  const empty = await resolveKeys(config, identity({ keyId: null }), board().transport);
  assert.deepEqual(empty, { problem: 'board-has-no-key' });
});

test('a server without key rotation is never asked about the key state when the shared key is not the board key', async () => {
  const { transport, calls } = board(answer('none'));
  const withoutRotation = new Set([...SERVER_HAS].filter((feature) => feature !== 'key.rotation'));
  const checked = await resolveKeys(
    { url: 'https://board.example', token: 't', dataKey: generateDataKey() },
    identity({ features: withoutRotation }),
    transport,
  );
  assert.equal('problem' in checked && checked.problem, 'different-key');
  assert.deepEqual(calls, []);
});

test('two key ids in one connection are refused instead of guessed', async () => {
  const { transport } = board({ state: 'granted', keyId: '0123456789abcdef', grant: GRANT });
  await assert.rejects(resolveKeys(config, identity(), transport), /two different data keys/);
});

test('a backend connects through its grant and seals with the key it opened', async () => {
  const seen: string[] = [];
  const fetcher = async (url: string): Promise<Response> => {
    const command = url.slice(url.lastIndexOf('/') + 1);
    seen.push(command);
    const result = command === 'version' ? VERSION_ANSWER : answer('granted', GRANT);
    return new Response(JSON.stringify({ result }));
  };
  const redundant: boolean[] = [];
  const web = createWebBackend({
    loadConfig: () => ({ ...config, dataKey: DATA_KEY }),
    fetch: fetcher,
    onSharedKeyRedundant: () => redundant.push(true),
  });
  assert.equal((await web.keys()).keyId, (await deriveKeys(DATA_KEY, OWNER, { index: true })).keyId);
  assert.deepEqual(seen, ['version', 'get-key']);
  assert.deepEqual(redundant, [true]);
});

const ROTATED_FEATURES = new Set([...SERVER_HAS, 'key.rotation']);

// A board that rotated: a new data key, with the blind-index seed of the first key carried as an envelope under it.
async function rotatedBoard() {
  const dataKey = generateDataKey();
  const keys = await deriveKeys(dataKey, OWNER);
  const index = await seal(keys, 'key.index', 'index', indexSeedText(await indexSeedOf(DATA_KEY)));
  const grant = await wrapForMachine({
    owner: OWNER,
    machine: 'box',
    keyId: keys.keyId,
    dataKey,
    publicKey: MACHINE.publicKey,
  });
  return {
    dataKey,
    keys,
    index,
    grant,
    identity: identity({ keyId: keys.keyId, features: ROTATED_FEATURES }),
    answer: (state: MachineKeyState, withGrant = true): WireKeyState => ({
      state,
      keyId: keys.keyId,
      ...(state === 'granted' && withGrant ? { grant } : {}),
      index,
      rotated: true,
    }),
  };
}

test('a granted machine keeps the blind indexes it computed before the board rotated', async () => {
  const rotated = await rotatedBoard();
  const checked = await resolveKeys(config, rotated.identity, board(rotated.answer('granted')).transport);
  assert.ok('keys' in checked && checked.via === 'grant');
  assert.equal(checked.keys.keyId, rotated.keys.keyId);
  assert.equal(await dedupeKeyIndex(checked.keys, 'nightly'), await dedupeKeyIndex(KEYS, 'nightly'));
  const fromNewKeyAlone = await deriveKeys(rotated.dataKey, OWNER, { index: true });
  assert.notEqual(await dedupeKeyIndex(fromNewKeyAlone, 'nightly'), await dedupeKeyIndex(KEYS, 'nightly'));
});

test('a grant whose index envelope does not open is refused with a way out', async () => {
  const rotated = await rotatedBoard();
  const stranger = await seal(await deriveKeys(generateDataKey(), OWNER), 'key.index', 'index', 'AAAA');
  await assert.rejects(
    resolveKeys(config, rotated.identity, board({ ...rotated.answer('granted'), index: stranger }).transport),
    /index key the board holds does not open/,
  );
});

test('a machine on the old shared key is told the board rotated and how to enrol', async () => {
  const rotated = await rotatedBoard();
  const { transport, calls } = board(rotated.answer('none'));
  const checked = await resolveKeys(
    { ...config, machineKey: undefined, dataKey: DATA_KEY },
    rotated.identity,
    transport,
  );
  assert.ok('problem' in checked && checked.problem === 'different-key');
  assert.equal(keyProblemMessage(checked), 'the board\'s key was rotated; enrol this machine with "board key enrol"');
  assert.deepEqual(calls, ['state']);
});

test('a machine that already asked for its key is told to wait for the approval, not to enrol again', async () => {
  const rotated = await rotatedBoard();
  const checked = await resolveKeys(
    { ...config, dataKey: DATA_KEY },
    rotated.identity,
    board(rotated.answer('pending')).transport,
  );
  assert.ok('problem' in checked && checked.problem === 'key-waiting');
});

test('a shared key that is the board key is never asked about the key state', async () => {
  const { transport, calls } = board(answer('none'));
  const checked = await resolveKeys({ ...config, machineKey: undefined, dataKey: DATA_KEY }, identity(), transport);
  assert.ok('keys' in checked && checked.via === 'data-key');
  assert.deepEqual(calls, []);
});

// A board a backend connects to, then rotates: `version` and `get-key` answer for the key the board holds at the time.
async function rotatingBoard() {
  const rotated = await rotatedBoard();
  let rotatedNow = false;
  let granted = true;
  let now = 0;
  const seen: string[] = [];
  const watches: string[] = [];
  const fetcher = async (url: string, init: { body?: unknown }): Promise<Response> => {
    const command = url.slice(url.lastIndexOf('/') + 1);
    seen.push(command);
    if (command === 'set-watches')
      watches.push(String((JSON.parse(String(init.body)) as { body: { watches: string } }).body.watches));
    const result =
      command === 'version'
        ? { ...VERSION_ANSWER, keyId: rotatedNow ? rotated.keys.keyId : KEYS.keyId, features: [...ROTATED_FEATURES] }
        : command === 'get-key'
          ? rotatedNow
            ? rotated.answer(granted ? 'granted' : 'pending')
            : answer('granted', GRANT)
          : null;
    return new Response(JSON.stringify({ result }));
  };
  const backend = createSealedBackend({ loadConfig: () => config, fetch: fetcher, now: () => now });
  const watch = {
    id: '0123456789abcdef',
    name: 'ci',
    kind: 'ci' as const,
    label: 'CI #17',
    status: 'running',
    deadline: '2027-01-01T10:00:00.000Z',
    lastAttemptAt: '2027-01-01T09:00:00.000Z',
  };
  return {
    rotated,
    seen,
    watches,
    backend,
    watch,
    rotate: (options: { grant: boolean }) => {
      rotatedNow = true;
      granted = options.grant;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test('a backend connected before a rotation seals its next call under the new key', async () => {
  const board = await rotatingBoard();
  await board.backend.setWatches('t1', [board.watch], 0);
  assert.ok(await open(KEYS, 'watches', 'task:t1:agent', board.watches[0]!));

  board.rotate({ grant: true });
  board.advance(1000);
  await board.backend.setWatches('t1', [board.watch], 0);
  assert.deepEqual(board.seen, ['version', 'get-key', 'set-watches', 'set-watches'], 'a young connection asks nothing');

  board.advance(5000);
  await board.backend.setWatches('t1', [board.watch], 0);
  assert.deepEqual(board.seen.slice(4), ['version', 'get-key', 'set-watches']);
  const sealed = board.watches[2]!;
  await assert.rejects(open(KEYS, 'watches', 'task:t1:agent', sealed));
  assert.ok(await open(board.rotated.keys, 'watches', 'task:t1:agent', sealed));
});

test('a connection whose board key did not change asks only the version, and keeps its keys', async () => {
  const board = await rotatingBoard();
  await board.backend.setWatches('t1', [board.watch], 0);
  board.advance(60_000);
  await board.backend.setWatches('t1', [board.watch], 0);
  assert.deepEqual(board.seen, ['version', 'get-key', 'set-watches', 'version', 'set-watches']);
});

test('a machine the rotated board has not granted yet sends nothing instead of sealing under the old key', async () => {
  const board = await rotatingBoard();
  await board.backend.setWatches('t1', [board.watch], 0);
  board.rotate({ grant: false });
  board.advance(10_000);
  await assert.rejects(board.backend.setWatches('t1', [board.watch], 0), /waiting for its key/);
  assert.equal(board.watches.length, 1);
});
