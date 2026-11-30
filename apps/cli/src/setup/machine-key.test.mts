import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodeDataKey } from '@agent-board/shared';
import { DATA_KEY } from '../__tests__/helpers/fakes.mts';
import { fixture } from '../__tests__/helpers/migration.mts';
import { listBackups } from '../migrate/backup.mts';
import { lockPath, takeLock } from '../migrate/lock.mts';
import { createMachineKey, describeMachineKey, removeSharedDataKey, storeMachineKey } from './machine-key.mts';

const ENV_BEFORE = `# mine\nAGENT_BOARD_TOKEN=abm_t\nAGENT_BOARD_DATA_KEY=${encodeDataKey(DATA_KEY)}\nOTHER=1\n`;

function machine(env = ENV_BEFORE) {
  const f = fixture([]);
  const envPath = join(f.deps.paths.configDir, 'env');
  writeFileSync(envPath, env, { mode: 0o600 });
  return { f, envPath, stateDir: f.deps.paths.stateDir };
}

test('a made key describes itself the same way when it is read back from env', async () => {
  const made = await createMachineKey();
  assert.match(made.line, /^abp1_/);
  assert.match(made.publicKey, /^abq1\./);
  assert.match(made.fingerprint, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  assert.deepEqual(await describeMachineKey(made.line), made);
  await assert.rejects(describeMachineKey('abp1_nope'));
});

test('storing a key backs the config up first, then changes only its own line, keeping mode 600', async () => {
  const { f, envPath, stateDir } = machine();
  try {
    const key = await createMachineKey();
    const backup = storeMachineKey(f.deps, key.line);
    assert.equal(readFileSync(envPath, 'utf8'), `${ENV_BEFORE}AGENT_BOARD_MACHINE_KEY=${key.line}\n`);
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    const [entry] = listBackups(stateDir);
    assert.equal(entry?.manifest.kind, 'key');
    assert.equal(entry?.dir, backup);
    assert.equal(readFileSync(join(backup, 'config', 'env'), 'utf8'), ENV_BEFORE);
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('an env that is a link is not replaced and nothing is backed up', async () => {
  const { f, envPath, stateDir } = machine();
  try {
    const real = join(f.dir, 'elsewhere');
    writeFileSync(real, ENV_BEFORE, { mode: 0o600 });
    rmSync(envPath);
    symlinkSync(real, envPath);
    await assert.rejects(async () => storeMachineKey(f.deps, 'abp1_x'), /not a regular file/);
    assert.deepEqual(listBackups(stateDir), []);
    assert.equal(readFileSync(real, 'utf8'), ENV_BEFORE);
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('promotion removes the data key line only, after a backup that still holds it', async () => {
  const { f, envPath, stateDir } = machine();
  try {
    removeSharedDataKey(f.deps);
    assert.equal(readFileSync(envPath, 'utf8'), '# mine\nAGENT_BOARD_TOKEN=abm_t\nOTHER=1\n');
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    const [entry] = listBackups(stateDir);
    assert.equal(entry?.manifest.kind, 'key');
    assert.equal(readFileSync(join(entry?.dir ?? '', 'config', 'env'), 'utf8'), ENV_BEFORE);
    assert.ok(f.printed.some((line) => line.startsWith('removed the shared data key from env')));
    assert.equal(existsSync(lockPath(stateDir)), false, 'the lock is released');

    f.printed.length = 0;
    removeSharedDataKey(f.deps);
    assert.equal(listBackups(stateDir).length, 1, 'a second promotion has nothing to remove and backs up nothing');
    assert.deepEqual(f.printed, []);
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});

test('promotion leaves env alone while another process holds the migration lock', async () => {
  const { f, envPath, stateDir } = machine();
  try {
    mkdirSync(join(stateDir, 'migration'), { recursive: true });
    takeLock(stateDir, { adoptParent: false, pid: process.ppid });
    removeSharedDataKey(f.deps);
    assert.equal(readFileSync(envPath, 'utf8'), ENV_BEFORE);
    assert.deepEqual(listBackups(stateDir), []);
    assert.ok(existsSync(lockPath(stateDir)), 'the holder keeps its lock');
  } finally {
    rmSync(f.dir, { recursive: true });
  }
});
