import { UsageError } from '../cli.mts';
import { verifyContract } from '../backend/contract-check.mts';
import { webKeyTransport } from '../backend/machine-key.mts';
import { plainLine } from '../output/terminal.mts';
import { releaseOf } from '../migrate/deps.mts';
import { cliVersion } from '../self/version.mts';
import { keyEnrol, keyStatus } from '../setup/key-commands.mts';
import type { KeyCommandDeps } from '../setup/key-commands.mts';
import { examples, paragraphs, SETUP } from './help-text.mts';
import { realMigrationDeps } from './migration-deps.mts';
import type { ProgramShared } from './program-shared.mts';

const ACTIONS = ['enrol', 'status'] as const;
type Action = (typeof ACTIONS)[number];
const isAction = (word: string): word is Action => ACTIONS.some((action) => action === word);

const BOARD_TIMEOUT_MS = 15_000;

export function keyCommandDeps(shared: ProgramShared, wait: boolean): KeyCommandDeps {
  const { options, out } = shared;
  const files = realMigrationDeps(shared);
  return {
    files: {
      paths: files.paths,
      platform: files.platform,
      env: files.env,
      home: files.home,
      version: releaseOf(options.version ?? cliVersion()),
      cliApi: files.cliApi,
      now: files.now,
      print: out,
    },
    transport: options.keyTransport ?? webKeyTransport(undefined, BOARD_TIMEOUT_MS),
    verify: options.verifyServer ?? ((config) => verifyContract(config, undefined, BOARD_TIMEOUT_MS)),
    wait,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: () => (options.now ?? (() => new Date()))().getTime(),
  };
}

export function registerKeyCommand(shared: ProgramShared): void {
  const { program, options, notInRun } = shared;
  program
    .command('key')
    .helpGroup(SETUP)
    .summary('give this machine a key of its own, or show the state of the one it has')
    .description(
      paragraphs(
        "`enrol` makes this machine's own key pair (ECDH P-256), writes the private half to env as AGENT_BOARD_MACHINE_KEY (mode 600, after a backup of the config files), sends the board the public half and prints its fingerprint. Compare that fingerprint with the one Settings › Machines shows and approve it there: the browser then hands this machine the data key, wrapped so that only this machine's private key opens it. The private key never leaves this machine, and the board stores only the public key and the wrapped data key.",
        'From a terminal `enrol` waits up to 10 minutes for the approval, looking every 3 seconds; Ctrl-C leaves the request pending, and `board doctor` shows where it stands. Without a terminal it asks and returns. Run again on a machine that has a key, it asks for the same key again, which changes nothing. --force makes a new key pair after backing up env; the new key must be approved again, and the old one stops working once it is. A board whose server cannot grant keys yet is refused with a message.',
        'A machine that holds the shared data key (AGENT_BOARD_DATA_KEY) keeps working on it until its own key is approved, and the next dispatch tick then removes the shared key from env, after a backup. `status` prints whether the board granted this machine its key, the key fingerprint and the board key id.',
        'Not available inside a board run.',
      ),
    )
    .usage('[enrol | status] [options]')
    .argument('<action>', 'enrol or status')
    .option('--force', 'enrol: make a new key pair even when this machine has one')
    .addHelpText('after', examples('board key enrol', 'board key enrol --force', 'board key status'))
    .action(async (action: string, flags: { force?: boolean }) => {
      if (!isAction(action))
        throw new UsageError(`key takes ${ACTIONS.join(' or ')}: not "${plainLine(action).slice(0, 40)}"`);
      if (flags.force === true && action !== 'enrol') throw new UsageError('--force belongs to enrol');
      notInRun(`board key ${action} is not available inside a board run`);
      const interactive = options.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
      if (action === 'enrol') await keyEnrol(keyCommandDeps(shared, interactive), flags);
      else await keyStatus(keyCommandDeps(shared, false));
    });
}
