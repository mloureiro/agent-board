import assert from 'node:assert/strict';
import { lstatSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodeDataKey, machineKeyFingerprint, publicKeyOf, decodeMachinePrivateKey } from '@agent-board/shared';
import { DATA_KEY } from '../__tests__/helpers/fakes.mts';
import { fixture } from '../__tests__/helpers/migration.mts';
import { BackendError } from '../backend/backend.mts';
import type { KeyTransport } from '../backend/machine-key.mts';
import { parseEnv } from '../config/env-file.mts';
import { stepContext } from './deps.mts';
import { runMachineKeyStep } from './machine-key-step.mts';
import { MIGRATION_STEPS } from './steps.mts';

const RAW = `AGENT_BOARD_TOKEN=abm_t\nAGENT_BOARD_DATA_KEY=${encodeDataKey(DATA_KEY)}\n`;

function machine(env: string) {
  const f = fixture([]);
  const envPath = join(f.deps.paths.configDir, 'env');
  writeFileSync(envPath, env, { mode: 0o600 });
  const requests: { url: string; token: string; publicKey: string }[] = [];
  const transport: KeyTransport = {
    state: async () => assert.fail('the step only asks'),
    request: async (access, publicKey) => {
      requests.push({ ...access, publicKey });
      return 'pending';
    },
  };
  return { f, envPath, requests, transport, context: stepContext(f.deps, new AbortController().signal) };
}

test('the step gives a machine with only the shared key a key pair, asks for approval and keeps the shared key', async () => {
  const { f, envPath, requests, transport, context } = machine(RAW);
  try {
    await runMachineKeyStep(context, transport);
    const values = parseEnv(readFileSync(envPath, 'utf8'));
    assert.equal(values['AGENT_BOARD_DATA_KEY'], encodeDataKey(DATA_KEY));
    const line = values['AGENT_BOARD_MACHINE_KEY'] ?? '';
    assert.match(line, /^abp1_/);
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    const publicKey = await publicKeyOf(decodeMachinePrivateKey(line));
    assert.deepEqual(requests, [{ url: 'https://board.example.com', token: 'abm_t', publicKey }]);
    const fingerprint = await machineKeyFingerprint(publicKey);
    assert.ok(f.printed.some((printed) => printed.includes(fingerprint) && printed.includes('Settings › Machines')));
    assert.ok(!f.printed.join('\n').includes(line));
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('the step changes nothing on a machine that has a key pair already or holds no key', async () => {
  const enrolled = machine(`${RAW}AGENT_BOARD_MACHINE_KEY=abp1_present\n`);
  const empty = machine('AGENT_BOARD_TOKEN=abm_t\n');
  try {
    for (const { envPath, transport, context, requests } of [enrolled, empty]) {
      const before = readFileSync(envPath, 'utf8');
      await runMachineKeyStep(context, transport);
      assert.equal(readFileSync(envPath, 'utf8'), before);
      assert.deepEqual(requests, []);
    }
  } finally {
    rmSync(enrolled.f.dir, { recursive: true });
    rmSync(empty.f.dir, { recursive: true });
  }
});

test('a symlinked env stays a symlink, its target is untouched and the board is not asked', async () => {
  const { f, envPath, requests, transport, context } = machine(RAW);
  try {
    const target = join(f.dir, 'elsewhere-env');
    renameSync(envPath, target);
    symlinkSync(target, envPath);
    await runMachineKeyStep(context, transport);
    assert.ok(lstatSync(envPath).isSymbolicLink());
    assert.equal(readFileSync(target, 'utf8'), RAW);
    assert.deepEqual(requests, []);
    assert.ok(f.printed.some((line) => line.includes('board key enrol') && line.includes('by hand')));
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('a board that cannot be asked now does not stop the step: the key is kept and the next tick asks', async () => {
  const { f, envPath, context } = machine(RAW);
  try {
    const failing: KeyTransport = {
      state: async () => assert.fail('the step only asks'),
      request: async () => {
        throw new BackendError('cannot reach https://board.example.com: offline');
      },
    };
    await runMachineKeyStep(context, failing);
    assert.match(readFileSync(envPath, 'utf8'), /AGENT_BOARD_MACHINE_KEY=abp1_/);
    assert.ok(f.printed.some((line) => line.includes('the next dispatch tick asks again')));
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('the registry declares the step as an automatic one that this release brings', () => {
  const step = MIGRATION_STEPS.find((candidate) => candidate.id === 'machine-key');
  assert.equal(step?.kind, 'auto');
  assert.equal(step?.since, '0.42.0');
});
