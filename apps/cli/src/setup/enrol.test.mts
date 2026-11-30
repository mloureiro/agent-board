import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MachineKeyState } from '@agent-board/shared';
import { KEYS, OWNER, SERVER_API, SERVER_HAS } from '../__tests__/helpers/fakes.mts';
import { BackendError } from '../backend/backend.mts';
import type { ServerIdentity } from '../backend/contract-check.mts';
import { ENROL_LIMIT_MS, ENROL_POLL_MS, requestKey } from './enrol.mts';
import type { EnrolDeps } from './enrol.mts';

const KEY = { publicKey: 'abq1.key', fingerprint: 'K7QM-2XPD-9RTA-44FV' };

function scenario(
  options: { asked?: MachineKeyState; looks?: MachineKeyState[]; wait?: boolean; features?: ReadonlySet<string> } = {},
) {
  const printed: string[] = [];
  const log = { requests: [] as string[], looks: 0, slept: [] as number[] };
  let clock = 0;
  const looks = [...(options.looks ?? [])];
  const deps: EnrolDeps = {
    access: { url: 'https://board.example', token: 'abm_t' },
    transport: {
      request: async (_access, publicKey) => {
        log.requests.push(publicKey);
        return options.asked ?? 'pending';
      },
      state: async () => {
        log.looks += 1;
        return { state: looks.shift() ?? 'pending', keyId: KEYS.keyId };
      },
    },
    verify: async (): Promise<ServerIdentity> => ({
      owner: OWNER,
      keyId: KEYS.keyId,
      api: SERVER_API,
      features: options.features ?? SERVER_HAS,
    }),
    print: (line) => printed.push(line),
    wait: options.wait ?? true,
    sleep: async (ms) => {
      log.slept.push(ms);
      clock += ms;
    },
    now: () => clock,
  };
  return { deps, printed, log };
}

test('a key that waits for approval prints its fingerprint, looks every 3 seconds and ends granted', async () => {
  const { deps, printed, log } = scenario({ looks: ['pending', 'pending', 'granted'] });
  assert.equal(await requestKey(deps, KEY), 'granted');
  assert.deepEqual(log.requests, [KEY.publicKey]);
  assert.deepEqual(log.slept, [ENROL_POLL_MS, ENROL_POLL_MS, ENROL_POLL_MS]);
  assert.ok(printed[0]?.includes(KEY.fingerprint));
  assert.ok(printed.some((line) => line.includes(`its fingerprint must read ${KEY.fingerprint}`)));
  assert.equal(printed.at(-1), 'approved: this machine has its own key now');
});

test('a refusal while waiting ends the wait and names the way out', async () => {
  const { deps, printed } = scenario({ looks: ['pending', 'rejected'] });
  assert.equal(await requestKey(deps, KEY), 'rejected');
  assert.match(printed.at(-1) ?? '', /board key enrol --force/);
});

test('without a terminal the request is sent and nothing waits', async () => {
  const { deps, printed, log } = scenario({ wait: false });
  assert.equal(await requestKey(deps, KEY), 'pending');
  assert.deepEqual(log.slept, []);
  assert.equal(log.looks, 0);
  assert.ok(printed.some((line) => line.startsWith('not waiting')));
});

test('a wait that nobody answers ends after 10 minutes and leaves the request pending', async () => {
  const { deps, printed, log } = scenario();
  assert.equal(await requestKey(deps, KEY), 'pending');
  assert.equal(log.slept.length, ENROL_LIMIT_MS / ENROL_POLL_MS);
  assert.match(printed.at(-1) ?? '', /still waiting after 10 minutes/);
});

test('a key the board has approved or refused already ends at once', async () => {
  const granted = scenario({ asked: 'granted' });
  assert.equal(await requestKey(granted.deps, KEY), 'granted');
  assert.equal(granted.log.looks, 0);
  const refused = scenario({ asked: 'rejected' });
  assert.equal(await requestKey(refused.deps, KEY), 'rejected');
  assert.equal(refused.log.looks, 0);
});

test('a server that cannot grant keys is refused before anything is sent', async () => {
  const { deps, log } = scenario({ features: new Set(['events']) });
  await assert.rejects(
    requestKey(deps, KEY),
    (error: unknown) =>
      error instanceof BackendError &&
      error.missingFeature === 'machine.key-grant' &&
      /does not support a key of its own for each machine yet/.test(error.message),
  );
  assert.deepEqual(log.requests, []);
});
