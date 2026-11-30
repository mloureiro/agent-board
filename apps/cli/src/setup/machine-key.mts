import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodeMachinePrivateKey,
  encodeMachinePrivateKey,
  generateMachineKey,
  machineKeyFingerprint,
  publicKeyOf,
} from '@agent-board/shared';
import { DATA_KEY_ENV, MACHINE_KEY_ENV } from '../backend/web-config.mts';
import { parseEnv } from '../config/env-file.mts';
import { setEnvValue } from '../config/env-edit.mts';
import { createBackup } from '../migrate/backup.mts';
import type { MigrationDeps } from '../migrate/deps.mts';
import { writeFileAtomic } from '../migrate/layout.mts';
import { LockHeldError, releaseLock, takeLock } from '../migrate/lock.mts';
import { unitFilesOf } from '../migrate/units.mts';
import { errorText } from '../output/text.mts';
import { SystemError } from './system.mts';

export interface MachineKeyMaterial {
  line: string;
  publicKey: string;
  fingerprint: string;
}

export type KeyFileDeps = Pick<
  MigrationDeps,
  'paths' | 'platform' | 'env' | 'home' | 'version' | 'cliApi' | 'now' | 'print'
>;

export async function createMachineKey(): Promise<MachineKeyMaterial> {
  const { privateKey, publicKey } = await generateMachineKey();
  return { line: encodeMachinePrivateKey(privateKey), publicKey, fingerprint: await machineKeyFingerprint(publicKey) };
}

export async function describeMachineKey(line: string): Promise<MachineKeyMaterial> {
  const publicKey = await publicKeyOf(decodeMachinePrivateKey(line));
  return { line, publicKey, fingerprint: await machineKeyFingerprint(publicKey) };
}

export function envFile(deps: Pick<KeyFileDeps, 'paths'>): { path: string; text: string } {
  const path = join(deps.paths.configDir, 'env');
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined || !info.isFile())
    throw new SystemError(`${path} is not a regular file; a symlink is not replaced, so edit it by hand`);
  return { path, text: readFileSync(path, 'utf8') };
}

function backUpThenWrite(deps: KeyFileDeps, change: (text: string) => string): string {
  const { path, text } = envFile(deps);
  const backup = createBackup({
    stateDir: deps.paths.stateDir,
    kind: 'key',
    from: deps.version,
    to: deps.version,
    cliApi: deps.cliApi,
    configDir: deps.paths.configDir,
    unitFiles: unitFilesOf(deps.platform, deps.env, deps.home),
    platform: deps.platform,
    now: deps.now(),
  });
  writeFileAtomic(path, change(text), 0o600);
  return backup.dir;
}

export function storeMachineKey(deps: KeyFileDeps, line: string): string {
  return backUpThenWrite(deps, (text) => setEnvValue(text, MACHINE_KEY_ENV, line));
}

export function removeSharedDataKey(deps: KeyFileDeps): void {
  try {
    takeLock(deps.paths.stateDir, { adoptParent: false });
  } catch (error) {
    if (error instanceof LockHeldError) return;
    throw error;
  }
  try {
    if (parseEnv(envFile(deps).text)[DATA_KEY_ENV] === undefined) return;
    const backup = backUpThenWrite(deps, (text) => setEnvValue(text, DATA_KEY_ENV, null));
    deps.print(`removed the shared data key from env: this machine has its own key; the backup is at ${backup}`);
  } catch (error) {
    deps.print(`WARN could not remove the shared data key from env: ${errorText(error)}`);
  } finally {
    releaseLock(deps.paths.stateDir);
  }
}
