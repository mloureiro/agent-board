import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeMachinePrivateKey, machineKeyFingerprint, publicKeyOf } from '@agent-board/shared';
import { KEYS, OWNER, SERVER_API, SERVER_HAS } from '../__tests__/helpers/fakes.mts';
import { UsageError } from '../cli.mts';
import { parseEnv } from '../config/env-file.mts';
import { runBoard } from './program.mts';
import type { ProgramOptions } from './program-shared.mts';

function board() {
  const dir = mkdtempSync(join(tmpdir(), 'board-key-test-'));
  const configDir = join(dir, 'cfg');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'web.json'), '{"url":"https://board.example.com"}\n');
  writeFileSync(join(configDir, 'env'), 'AGENT_BOARD_TOKEN=abm_t\n', { mode: 0o600 });
  const out: string[] = [];
  const asked: string[] = [];
  const env = {
    AGENT_BOARD_CONFIG_DIR: configDir,
    AGENT_BOARD_STATE_DIR: join(dir, 'state'),
    XDG_CONFIG_HOME: join(dir, 'xdg'),
    HOME: dir,
    PATH: '',
  };
  const options: ProgramOptions = {
    env,
    writeOut: (text) => out.push(text),
    interactive: false,
    platform: 'linux',
    verifyServer: async () => ({ owner: OWNER, keyId: KEYS.keyId, api: SERVER_API, features: SERVER_HAS }),
    keyTransport: {
      request: async (_access, publicKey) => {
        asked.push(publicKey);
        return 'pending';
      },
      state: async () => ({ state: 'pending', keyId: KEYS.keyId }),
    },
  };
  const key = (): string => parseEnv(readFileSync(join(configDir, 'env'), 'utf8'))['AGENT_BOARD_MACHINE_KEY'] ?? '';
  return { dir, env, out, asked, options, key };
}

test('board key enrol makes the key, asks the board and prints the fingerprint; board key status then reads it back', async () => {
  const b = board();
  try {
    await runBoard(['key', 'enrol'], b.options);
    const publicKey = await publicKeyOf(decodeMachinePrivateKey(b.key()));
    assert.deepEqual(b.asked, [publicKey]);
    const fingerprint = await machineKeyFingerprint(publicKey);
    assert.match(b.out.join(''), new RegExp(`this machine's key: ${fingerprint}`));
    b.out.length = 0;
    await runBoard(['key', 'status'], b.options);
    assert.equal(b.out.join(''), `machine key: pending\nfingerprint: ${fingerprint}\nboard key id: ${KEYS.keyId}\n`);
  } finally {
    rmSync(b.dir, { recursive: true });
  }
});

test('board key is refused inside a run, takes enrol or status, and --force only with enrol', async () => {
  const b = board();
  try {
    await assert.rejects(
      runBoard(['key', 'enrol'], { ...b.options, env: { ...b.env, AGENT_BOARD_TASK: 'Zt0Test1' } }),
      /not available inside a board run/,
    );
    await assert.rejects(
      runBoard(['key', 'status'], { ...b.options, env: { ...b.env, AGENT_BOARD_TASK: 'Zt0Test1' } }),
      /not available inside a board run/,
    );
    await assert.rejects(runBoard(['key', 'rotate'], b.options), UsageError);
    await assert.rejects(runBoard(['key', 'status', '--force'], b.options), /--force belongs to enrol/);
    assert.equal(b.key(), '');
    assert.deepEqual(b.asked, []);
  } finally {
    rmSync(b.dir, { recursive: true });
  }
});
