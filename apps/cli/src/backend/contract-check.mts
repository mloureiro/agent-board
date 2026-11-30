import {
  API_VERSION,
  deriveKeys,
  machineKeyFingerprint,
  open,
  parseIndexSeed,
  MIN_SERVER,
  parseVersion,
  parseVersionAgentsVersion,
  parseVersionCli,
  parseVersionCatalogIndex,
  parseVersionDirsIndex,
  parseVersionFeatures,
  parseVersionIdentity,
  parseVersionUsageIndex,
  parseVersionFeeds,
  publicKeyOf,
  unwrapForMachine,
} from '@agent-board/shared';
import type { Keys, WireKeyState } from '@agent-board/shared';
import { isCompiledBinary } from '../self/self.mts';
import { asBackendError, BackendError, callServer } from './backend.mts';
import type { Fetch } from './backend.mts';
import type { KeyTransport } from './machine-key.mts';
import type { BoardAccess, WebConfig } from './web-config.mts';

function mismatch(kind: 'cli-older' | 'server-older', message: string, status?: number): BackendError {
  const error = new BackendError(message, status);
  error.contractMismatch = kind;
  return error;
}

// How to bring this CLI up to the board's API: a binary updates itself, a checkout is pulled.
export const updateCliHint = (): string =>
  isCompiledBinary() ? 'run "board self-update"' : 'run "git pull" and "pnpm install" in the checkout';

// Whose board this is and which data key it expects (null before encryption is set up).
export interface ServerIdentity {
  owner: string;
  keyId: string | null;
  // The API range the server speaks: its own break level and the oldest client level it serves.
  api: { version: number; minClient: number };
  // What the server can do beyond the range; the baseline for a server that names none.
  features: ReadonlySet<string>;
  // The newest CLI release the board knows of; absent from a server that does not say.
  cli?: string;
  // The blind index of the directory list this machine last sent; absent when the board holds none or does not say.
  dirsIndex?: string;
  // The same for the catalogue of skills and models.
  catalogIndex?: string;
  // The same for the usage status.
  usageIndex?: string;
  // The same for the feeds, and the requests of the user that wait for this machine.
  feedsIndex?: string;
  feedRequests?: string[];
  // The version of the agent definitions the board holds for every machine; absent when it holds none or does not say.
  agentsVersion?: number;
}

// Asks the server for its API range and refuses a CLI the server no longer serves and a server older than the CLI
// works with; returns whose board it is.
export async function verifyContract(
  config: Pick<WebConfig, 'url' | 'token'>,
  fetcher?: Fetch,
  timeoutMs?: number,
): Promise<ServerIdentity> {
  let version: unknown;
  let served: { version: number; minClient: number };
  try {
    version = await callServer(config, 'version', {}, fetcher, timeoutMs);
    served = parseVersion(version);
  } catch (error) {
    // A server from before the version command.
    if (error instanceof BackendError && error.status === 404 && error.fromApi) {
      throw mismatch(
        'server-older',
        `the board server is older than this CLI: it does not know the version command; the CLI needs API ${MIN_SERVER} or newer; update the board server`,
        404,
      );
    }
    throw asBackendError('version', error);
  }
  if (API_VERSION < served.minClient)
    throw mismatch(
      'cli-older',
      `this CLI is older than the board server: it speaks API ${API_VERSION}, the server serves clients from ${served.minClient}; ${updateCliHint()}`,
    );
  if (served.version < MIN_SERVER)
    throw mismatch(
      'server-older',
      `the board server is older than this CLI: it speaks API ${served.version}, the CLI needs ${MIN_SERVER} or newer; update the board server`,
    );
  try {
    const identity = parseVersionIdentity(version);
    const cli = parseVersionCli(version);
    const dirsIndex = parseVersionDirsIndex(version);
    const catalogIndex = parseVersionCatalogIndex(version);
    const usageIndex = parseVersionUsageIndex(version);
    const feeds = parseVersionFeeds(version);
    const agentsVersion = parseVersionAgentsVersion(version);
    return {
      ...identity,
      api: served,
      features: parseVersionFeatures(version),
      ...(cli === null ? {} : { cli }),
      ...(dirsIndex === null ? {} : { dirsIndex }),
      ...(catalogIndex === null ? {} : { catalogIndex }),
      ...(usageIndex === null ? {} : { usageIndex }),
      ...(feeds.index === null ? {} : { feedsIndex: feeds.index }),
      ...(feeds.requests.length === 0 ? {} : { feedRequests: feeds.requests }),
      ...(agentsVersion === null ? {} : { agentsVersion }),
    };
  } catch (error) {
    throw asBackendError('version', error);
  }
}

export type DataKeyCheck =
  | { keys: Keys }
  | { problem: 'board-has-no-key' }
  | { problem: 'different-key'; mine: string; boards: string; rotated?: true };

// The keys of a data key, with the blind-index key the board carries when it sent the sealed seed (a board that rotated or
// was imported keeps the seed of its first key, which the data key no longer derives).
async function deriveBoardKeys(dataKey: Uint8Array, owner: string, index?: string): Promise<Keys> {
  if (index === undefined) return deriveKeys(dataKey, owner, { index: true });
  const keys = await deriveKeys(dataKey, owner);
  const text = await open(keys, 'key.index', 'index', index).catch(() => undefined);
  const indexSeed = text === undefined ? undefined : parseIndexSeed(text);
  if (indexSeed === undefined)
    throw new BackendError('the index key the board holds does not open with this key: run "board key enrol --force"');
  return deriveKeys(dataKey, owner, { index: true, indexSeed });
}

// Whether the data key is the board's: derives the keys for this board's owner and compares key ids.
export async function checkDataKey(dataKey: Uint8Array, identity: ServerIdentity): Promise<DataKeyCheck> {
  if (identity.keyId === null) return { problem: 'board-has-no-key' };
  const keys = await deriveKeys(dataKey, identity.owner, { index: true });
  if (keys.keyId !== identity.keyId) return { problem: 'different-key', mine: keys.keyId, boards: identity.keyId };
  return { keys };
}

export type KeyProblem =
  | Exclude<DataKeyCheck, { keys: Keys }>
  | { problem: 'key-waiting'; state: 'none' | 'pending' | 'rejected'; fingerprint: string }
  | { problem: 'grant-unreadable'; fingerprint: string }
  | { problem: 'no-key-grants' };

export type KeyCheck =
  | { keys: Keys; via: 'data-key'; skipped?: KeyProblem }
  | { keys: Keys; via: 'grant'; sharedKeyRedundant: boolean }
  | KeyProblem;

export interface KeyConfig extends BoardAccess {
  machine?: string;
  dataKey?: Uint8Array;
  machineKey?: Uint8Array;
}

export interface ResolveOptions {
  requestWhenNone?: boolean;
}

type GrantCheck = Extract<KeyCheck, { via: 'grant' }> | KeyProblem;

async function fingerprintOf(machineKey: Uint8Array): Promise<{ publicKey: string; fingerprint: string }> {
  let publicKey: string;
  try {
    publicKey = await publicKeyOf(machineKey);
  } catch {
    throw new BackendError('AGENT_BOARD_MACHINE_KEY is not a usable machine key: run "board key enrol --force"');
  }
  return { publicKey, fingerprint: await machineKeyFingerprint(publicKey) };
}

async function openGrant(
  config: KeyConfig,
  machineKey: Uint8Array,
  identity: ServerIdentity & { keyId: string },
  transport: KeyTransport,
  options: ResolveOptions,
  asked: (answer: WireKeyState) => WireKeyState,
): Promise<GrantCheck> {
  const { publicKey, fingerprint } = await fingerprintOf(machineKey);
  let answer = asked(await transport.state(config));
  if (answer.state === 'none' && options.requestWhenNone !== false) {
    await transport.request(config, publicKey);
    answer = asked(await transport.state(config));
  }
  if (answer.state !== 'granted' || answer.grant === undefined)
    return {
      problem: 'key-waiting',
      state: answer.state === 'rejected' || answer.state === 'none' ? answer.state : 'pending',
      fingerprint,
    };
  if (answer.keyId !== identity.keyId)
    throw new BackendError('the board named two different data keys in one connection: try again');
  if (config.machine === undefined)
    throw new BackendError('this machine has no name the board accepts: fix "machine" in config.json');
  let dataKey: Uint8Array;
  try {
    dataKey = await unwrapForMachine({
      owner: identity.owner,
      machine: config.machine,
      keyId: identity.keyId,
      privateKey: machineKey,
      grant: answer.grant,
    });
  } catch {
    return { problem: 'grant-unreadable', fingerprint };
  }
  const keys = await deriveBoardKeys(dataKey, identity.owner, answer.index);
  const sharedKeyRedundant =
    config.dataKey !== undefined && (await deriveKeys(config.dataKey, identity.owner)).keyId === identity.keyId;
  return { keys, via: 'grant', sharedKeyRedundant };
}

export async function resolveKeys(
  config: KeyConfig,
  identity: ServerIdentity,
  transport: KeyTransport,
  options: ResolveOptions = {},
): Promise<KeyCheck> {
  if (identity.keyId === null) return { problem: 'board-has-no-key' };
  const { machineKey, dataKey } = config;
  let boardState: WireKeyState | undefined;
  const asked = (answer: WireKeyState): WireKeyState => (boardState = answer);
  const grant =
    machineKey !== undefined && identity.features.has('machine.key-grant')
      ? await openGrant(config, machineKey, { ...identity, keyId: identity.keyId }, transport, options, asked)
      : undefined;
  if (grant !== undefined && 'keys' in grant) return grant;
  if (dataKey !== undefined) {
    const checked = await checkDataKey(dataKey, identity);
    if (!('keys' in checked)) {
      if (checked.problem !== 'different-key' || !identity.features.has('key.rotation')) return checked;
      if (boardState === undefined) asked(await transport.state(config));
      if (boardState?.rotated !== true) return checked;
      if (grant !== undefined && 'problem' in grant && grant.problem === 'key-waiting') return grant;
      return { ...checked, rotated: true };
    }
    return { keys: checked.keys, via: 'data-key', ...(grant === undefined ? {} : { skipped: grant }) };
  }
  return grant ?? { problem: 'no-key-grants' };
}

export function keyProblemMessage(problem: KeyProblem): string {
  switch (problem.problem) {
    case 'board-has-no-key':
      return 'the board has no data key yet: set up encryption in the browser first';
    case 'different-key':
      if (problem.rotated === true) return 'the board\'s key was rotated; enrol this machine with "board key enrol"';
      return `this machine holds a different data key (id ${problem.mine}) than the board's (id ${problem.boards}): copy the current key from the board's Settings page into AGENT_BOARD_DATA_KEY, or enrol this machine with "board key enrol"`;
    case 'key-waiting':
      if (problem.state === 'rejected')
        return `this machine's key ${problem.fingerprint} was rejected in Settings › Machines: run "board key enrol --force" to ask with a new key`;
      if (problem.state === 'none')
        return `this machine has not asked the board for its key yet: run "board key enrol" (fingerprint ${problem.fingerprint})`;
      return `this machine is waiting for its key: approve ${problem.fingerprint} in Settings › Machines`;
    case 'grant-unreadable':
      return `the key the board granted to this machine (${problem.fingerprint}) does not open: run "board key enrol --force" and approve the new key in Settings › Machines`;
    case 'no-key-grants':
      return 'the board server does not support a key of its own for each machine yet, and this machine holds no shared data key: update the board server';
  }
}

export function keyProblemError(problem: KeyProblem): BackendError {
  const error = new BackendError(keyProblemMessage(problem));
  if (problem.problem === 'no-key-grants') error.missingFeature = 'machine.key-grant';
  return error;
}
