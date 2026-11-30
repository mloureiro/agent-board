import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { webKeyTransport } from '../backend/machine-key.mts';
import type { KeyTransport } from '../backend/machine-key.mts';
import { DATA_KEY_ENV, loadBoardAccess, MACHINE_KEY_ENV } from '../backend/web-config.mts';
import { readSecretFile } from '../config/config.mts';
import { setEnvValue } from '../config/env-edit.mts';
import { parseEnv } from '../config/env-file.mts';
import { errorText, shellQuote } from '../output/text.mts';
import { createMachineKey, envFile } from '../setup/machine-key.mts';
import { SystemError } from '../setup/system.mts';
import { writeFileAtomic } from './layout.mts';
import type { StepContext, StepOutcome } from './steps.mts';

const REQUEST_TIMEOUT_MS = 15_000;

function printLinkedEnvSteps(context: StepContext, envPath: string): void {
  const target = realpathSync(envPath);
  const [env, copy, real] = [envPath, `${envPath}.copy`, target].map(shellQuote);
  context.print(
    `${envPath} links to ${target}, and \`board key enrol\` does not write through a link, so this machine keeps the shared data key until you swap the link for a copy:`,
  );
  context.print(`  cp -L ${env} ${copy} && chmod 600 ${copy} && mv ${copy} ${env}`);
  context.print('  board key enrol');
  context.print(`  test ! -L ${env} && mv ${env} ${real} && ln -s ${real} ${env}`);
}

export async function runMachineKeyStep(
  context: StepContext,
  transport: KeyTransport = webKeyTransport(undefined, REQUEST_TIMEOUT_MS),
): Promise<StepOutcome | undefined> {
  const envPath = join(context.paths.configDir, 'env');
  const values = parseEnv(readSecretFile(envPath, 'credentials file'));
  if (values[MACHINE_KEY_ENV] !== undefined || values[DATA_KEY_ENV] === undefined) return undefined;
  let text: string;
  try {
    ({ text } = envFile(context));
  } catch (error) {
    if (!(error instanceof SystemError)) throw error;
    printLinkedEnvSteps(context, envPath);
    return undefined;
  }
  const key = await createMachineKey();
  writeFileAtomic(envPath, setEnvValue(text, MACHINE_KEY_ENV, key.line), 0o600);
  context.print(`this machine has a key of its own now: ${key.fingerprint}`);
  try {
    await transport.request(loadBoardAccess(context.paths.configDir), key.publicKey);
    context.print(
      `approve ${key.fingerprint} in Settings › Machines; until then this machine keeps working on the shared data key`,
    );
  } catch (error) {
    context.print(`could not ask the board for the key now (${errorText(error)}); the next dispatch tick asks again`);
  }
  return undefined;
}
