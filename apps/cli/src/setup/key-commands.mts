import { join } from 'node:path';
import { requireFeature } from '../backend/backend.mts';
import { loadBoardAccess, MACHINE_KEY_ENV } from '../backend/web-config.mts';
import { ReportedFailure, UsageError } from '../cli.mts';
import { readSecretFile } from '../config/config.mts';
import { parseEnv } from '../config/env-file.mts';
import { requestKey } from './enrol.mts';
import type { EnrolDeps, EnrolOutcome } from './enrol.mts';
import { createMachineKey, describeMachineKey, storeMachineKey } from './machine-key.mts';
import type { KeyFileDeps, MachineKeyMaterial } from './machine-key.mts';

export interface KeyCommandDeps extends Omit<EnrolDeps, 'access' | 'print'> {
  files: KeyFileDeps;
}

const envValues = (deps: KeyCommandDeps): Record<string, string> =>
  parseEnv(readSecretFile(join(deps.files.paths.configDir, 'env'), 'credentials file'));

async function heldKey(line: string | undefined): Promise<MachineKeyMaterial | undefined> {
  if (line === undefined) return undefined;
  try {
    return await describeMachineKey(line);
  } catch {
    throw new UsageError(`${MACHINE_KEY_ENV} in env is not a machine key: run "board key enrol --force"`);
  }
}

export async function keyEnrol(deps: KeyCommandDeps, flags: { force?: boolean }): Promise<EnrolOutcome> {
  const { print } = deps.files;
  const access = loadBoardAccess(deps.files.paths.configDir);
  let key = flags.force === true ? undefined : await heldKey(envValues(deps)[MACHINE_KEY_ENV]);
  if (key === undefined) {
    key = await createMachineKey();
    const backup = storeMachineKey(deps.files, key.line);
    print(`wrote a new machine key to env; the old env is backed up at ${backup}`);
  }
  const outcome = await requestKey({ ...deps, access, print }, key);
  if (outcome === 'rejected') throw new ReportedFailure('the key was rejected');
  return outcome;
}

export async function keyStatus(deps: KeyCommandDeps): Promise<void> {
  const { print } = deps.files;
  const access = loadBoardAccess(deps.files.paths.configDir);
  const values = envValues(deps);
  const key = await heldKey(values[MACHINE_KEY_ENV]);
  if (key === undefined) {
    print(
      values['AGENT_BOARD_DATA_KEY'] === undefined
        ? 'machine key: none; run "board key enrol"'
        : 'machine key: none; this machine holds the shared data key: run "board key enrol"',
    );
    return;
  }
  requireFeature((await deps.verify(access)).features, 'machine.key-grant');
  const { state, keyId } = await deps.transport.state(access);
  print(`machine key: ${state === 'none' ? 'none (the board has not heard of it: run "board key enrol")' : state}`);
  print(`fingerprint: ${key.fingerprint}`);
  print(`board key id: ${keyId ?? 'none (encryption is not set up)'}`);
}
