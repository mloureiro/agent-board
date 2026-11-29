import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeMachinePrivateKey, encodeDataKey, machineKeyFingerprint, publicKeyOf } from '@agent-board/shared';
import type { MachineKeyState } from '@agent-board/shared';
import { DATA_KEY, KEYS, OWNER, SERVER_API, SERVER_HAS } from '../__tests__/helpers/fakes.mts';
import { fixture } from '../__tests__/helpers/migration.mts';
import { ReportedFailure, UsageError } from '../cli.mts';
import { parseEnv } from '../config/env-file.mts';
import { listBackups } from '../migrate/backup.mts';
import { keyEnrol, keyStatus } from './key-commands.mts';
import type { KeyCommandDeps } from './key-commands.mts';

function machine(env = 'AGENT_BOARD_TOKEN=abm_t\n', answer: MachineKeyState = 'pending') {
  const f = fixture([]);
  const envPath = join(f.deps.paths.configDir, 'env');
  writeFileSync(envPath, env, { mode: 0o600 });
  const requests: string[] = [];
  const deps: KeyCommandDeps = {
    files: f.deps,
    transport: {
      request: async (access, publicKey) => {
        assert.equal(access.token, 'abm_t');
        requests.push(publicKey);
        return answer;
      },
      state: async () => ({ state: answer, keyId: KEYS.keyId }),
    },
    verify: async () => ({ owner: OWNER, keyId: KEYS.keyId, api: SERVER_API, features: SERVER_HAS }),
    wait: false,
    sleep: async () => undefined,
    now: () => 0,
  };
  const key = (): string => parseEnv(readFileSync(envPath, 'utf8'))['AGENT_BOARD_MACHINE_KEY'] ?? '';
  return { f, deps, envPath, requests, key };
}

test('enrolling writes a key to env after a backup, asks the board for its public half and prints the fingerprint', async () => {
  const { f, deps, envPath, requests, key } = machine();
  try {
    assert.equal(await keyEnrol(deps, {}), 'pending');
    const line = key();
    assert.match(line, /^abp1_/);
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    const publicKey = await publicKeyOf(decodeMachinePrivateKey(line));
    assert.deepEqual(requests, [publicKey]);
    const fingerprint = await machineKeyFingerprint(publicKey);
    assert.ok(f.printed.some((printed) => printed.includes(fingerprint)));
    assert.ok(!f.printed.join('\n').includes(line));
    const [backup] = listBackups(f.deps.paths.stateDir);
    assert.equal(backup?.manifest.kind, 'key');
    assert.equal(readFileSync(join(backup?.dir ?? '', 'config', 'env'), 'utf8'), 'AGENT_BOARD_TOKEN=abm_t\n');
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('enrolling again keeps the key and asks for the same one; --force makes a new one and backs the old one up', async () => {
  const { f, deps, requests, key } = machine();
  try {
    await keyEnrol(deps, {});
    const first = key();
    await keyEnrol(deps, {});
    assert.equal(key(), first);
    assert.equal(requests[1], requests[0]);
    assert.equal(listBackups(f.deps.paths.stateDir).length, 1, 'a key that exists is not written again');

    f.clock.now = new Date(f.clock.now.getTime() + 1000);
    await keyEnrol(deps, { force: true });
    assert.notEqual(key(), first);
    assert.notEqual(requests[2], requests[0]);
    const newest = listBackups(f.deps.paths.stateDir)[0];
    assert.match(readFileSync(join(newest?.dir ?? '', 'config', 'env'), 'utf8'), new RegExp(first));
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('a refusal fails the command, and a machine key that is not one is refused before anything is written', async () => {
  const refused = machine('AGENT_BOARD_TOKEN=abm_t\n', 'rejected');
  const damaged = machine('AGENT_BOARD_TOKEN=abm_t\nAGENT_BOARD_MACHINE_KEY=abp1_damaged\n');
  try {
    await assert.rejects(keyEnrol(refused.deps, {}), ReportedFailure);
    await assert.rejects(
      keyEnrol(damaged.deps, {}),
      (error: unknown) => error instanceof UsageError && /board key enrol --force/.test(error.message),
    );
    assert.deepEqual(damaged.requests, []);
    assert.deepEqual(listBackups(damaged.f.deps.paths.stateDir), []);
    await keyEnrol(damaged.deps, { force: true });
    assert.match(damaged.key(), /^abp1_.{20,}/);
  } finally {
    rmSync(refused.f.dir, { recursive: true });
    rmSync(damaged.f.dir, { recursive: true });
  }
});

test('status prints the state, the fingerprint and the key id, and never the private key', async () => {
  const { f, deps, key } = machine();
  try {
    await keyEnrol(deps, {});
    f.printed.length = 0;
    await keyStatus(deps);
    const fingerprint = await machineKeyFingerprint(await publicKeyOf(decodeMachinePrivateKey(key())));
    assert.deepEqual(f.printed, ['machine key: pending', `fingerprint: ${fingerprint}`, `board key id: ${KEYS.keyId}`]);
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('status says there is no key to show on a machine that holds none or only the shared one', async () => {
  const none = machine();
  const legacy = machine(`AGENT_BOARD_TOKEN=abm_t\nAGENT_BOARD_DATA_KEY=${encodeDataKey(DATA_KEY)}\n`);
  try {
    await keyStatus(none.deps);
    await keyStatus(legacy.deps);
    assert.deepEqual(none.f.printed, ['machine key: none; run "board key enrol"']);
    assert.match(legacy.f.printed[0] ?? '', /holds the shared data key: run "board key enrol"/);
  } finally {
    rmSync(none.f.dir, { recursive: true });
    rmSync(legacy.f.dir, { recursive: true });
  }
});
