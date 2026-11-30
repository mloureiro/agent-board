import {
  deriveKeys,
  generateDataKey,
  indexSeedOf,
  indexSeedText,
  isEnvelope,
  isSafeMachineName,
  isSafeTaskId,
  keyIndexBinding,
  machineKeyRecordBinding,
  open,
  parseIndexSeed,
  parseMachineKeyRecord,
  parseStoredKeys,
  resealRow,
  SEALED_ROW_COLUMNS,
  wrapForMachine,
  type Binding,
  type Keys,
  type KeyRotationState,
  type StoredKeys,
} from '../index.mts';
import { KeyError, type KdfParams } from './kdf.mts';
import type { Secret, Unlocker } from './keySlots.mts';
import type { BoardTransport } from './plainBoard.mts';
import { sealerFor } from './requests.mts';
import { openerFor } from './responses.mts';
import type { UiAccountSummary, UiRotationGrant, UiRotationRow, UiRotationTable } from './wire.mts';

/** The tables a rotation re-seals, in the order it does them: every table of an export that has a sealed column. */
export const ROTATION_TABLES: readonly UiRotationTable[] = [
  'task',
  'schedule',
  'note',
  'task_pr',
  'machine',
  'shared_agents',
  'link_rules',
  'title_rules',
  'transcript_event',
];

/** The columns that name a row of each table; a re-seal row carries these and the sealed columns, nothing else. */
export const ROTATION_ROW_KEYS: Record<UiRotationTable, readonly string[]> = {
  task: ['id'],
  schedule: ['id'],
  note: ['id'],
  task_pr: ['id'],
  machine: ['name'],
  shared_agents: ['version'],
  link_rules: ['version'],
  title_rules: ['version'],
  transcript_event: ['runId', 'seq'],
};

const SUMMARY_COUNT: Record<UiRotationTable, keyof UiAccountSummary> = {
  task: 'tasks',
  schedule: 'schedules',
  note: 'notes',
  task_pr: 'taskPrs',
  machine: 'machines',
  shared_agents: 'sharedAgents',
  link_rules: 'linkRules',
  title_rules: 'titleRules',
  transcript_event: 'transcriptEvents',
};

/** A rotation that cannot go on for a reason of its own, as opposed to a failed call to the board. */
export class RotationError extends Error {}

export interface RotationDeps {
  transport: BoardTransport;
  unlocker: Pick<Unlocker, 'openDataKey' | 'createKeySetup'>;
  owner: string;
}

/**
 * The state of a rotation this browser can work on: the keys of both sides, and the new data key, which wraps the grants of
 * the machines. `recoveryKey` is set only on the browser that began the rotation; a resumed one cannot show it again.
 */
export interface RotationSession {
  oldKeys: Keys;
  newKeys: Keys;
  newDataKey: Uint8Array;
  recoveryKey: string | null;
}

/** Zeroes the new data key. `runRotation` does it after a commit. */
export function disposeRotation(session: RotationSession): void {
  session.newDataKey.fill(0);
}

async function openOldKeys(
  deps: RotationDeps,
  stored: StoredKeys,
  passphrase: string,
): Promise<{ keys: Keys; seed: Uint8Array }> {
  const dataKey = await deps.unlocker.openDataKey(stored.slots, { kind: 'passphrase', passphrase });
  try {
    const keys = await deriveKeys(dataKey, deps.owner);
    if (keys.keyId !== stored.keyId) throw new KeyError('This key does not match the one the board is set up with.');
    if (stored.index === null) return { keys, seed: await indexSeedOf(dataKey) };
    const text = await open(keys, 'key.index', 'index', stored.index).catch(() => undefined);
    const seed = text === undefined ? undefined : parseIndexSeed(text);
    if (seed === undefined) throw new KeyError('The board’s index key does not open with this key.');
    return { keys, seed };
  } finally {
    dataKey.fill(0);
  }
}

export interface BeginOptions {
  /** What `keys.get` answered; no rotation may be open. */
  stored: StoredKeys;
  currentPassphrase: string;
  newPassphrase: string;
  kdf?: KdfParams;
}

/**
 * Makes the new data key with its own passphrase and recovery slots, carries the blind-index seed over as a sealed envelope
 * under it, and opens the rotation on the board. The board refuses while a task runs, which throws its message.
 */
export async function beginRotation(deps: RotationDeps, options: BeginOptions): Promise<RotationSession> {
  const { stored, currentPassphrase, newPassphrase, kdf } = options;
  if (stored.rotation !== null) throw new RotationError('A key rotation is already open.');
  const old = await openOldKeys(deps, stored, currentPassphrase);
  const newDataKey = generateDataKey();
  try {
    const created = await deps.unlocker.createKeySetup({
      owner: deps.owner,
      passphrase: newPassphrase,
      dataKey: newDataKey,
      ...(kdf === undefined ? {} : { kdf }),
    });
    const index = await sealerFor(created.keys)(keyIndexBinding(), indexSeedText(old.seed));
    await deps.transport.mutate('keys.rotation.begin', {
      keyId: stored.keyId,
      newKeyId: created.keys.keyId,
      slots: created.setup.slots,
      index,
    });
    return { oldKeys: old.keys, newKeys: created.keys, newDataKey, recoveryKey: created.recoveryKey };
  } catch (error) {
    newDataKey.fill(0);
    throw error;
  } finally {
    old.seed.fill(0);
  }
}

export interface ResumeOptions {
  /** What `keys.get` answered, with a rotation open. */
  stored: StoredKeys & { rotation: KeyRotationState };
  /** The keys this browser holds for the board's current key id. */
  oldKeys: Keys;
  /** The new passphrase (or the new recovery key) that opens the slots the rotation stored. */
  secret: Secret;
}

/** Opens the new key of a rotation that is already open, for a browser that did not begin it or lost its session. */
export async function resumeRotation(deps: RotationDeps, options: ResumeOptions): Promise<RotationSession> {
  const { stored, oldKeys, secret } = options;
  if (oldKeys.keyId !== stored.keyId) throw new RotationError('This browser does not hold the board’s current key.');
  const newDataKey = await deps.unlocker.openDataKey(stored.rotation.slots, secret);
  try {
    const newKeys = await deriveKeys(newDataKey, deps.owner);
    if (newKeys.keyId !== stored.rotation.newKeyId)
      throw new KeyError('This key does not match the one the rotation moves to.');
    return { oldKeys, newKeys, newDataKey, recoveryKey: null };
  } catch (error) {
    newDataKey.fill(0);
    throw error;
  }
}

/** What the screen shows while the rows move. */
export interface RotationProgress {
  phase: 'resealing' | 'granting' | 'committing';
  /** The table being re-sealed; null once all are. */
  table: UiRotationTable | null;
  tablesDone: number;
  tablesTotal: number;
  /** Rows of the current table sent in this run, and how many the board held when the run started. */
  tableRows: number;
  tableTotal: number;
  /** The same across tables; a table finished by an earlier run counts in full. */
  rows: number;
  total: number;
  /** Values that open under neither key and stay as they are. */
  unreadable: number;
}

export type RotationLock = <T>(run: () => Promise<T>) => Promise<{ held: true; value: T } | { held: false }>;

const LOCK_NAME = 'agent-board-key-rotation';

interface LockManagerLike {
  request<T>(name: string, options: { ifAvailable: true }, callback: (lock: object | null) => Promise<T>): Promise<T>;
  query(): Promise<{ held?: { name?: string }[] }>;
}

const lockManager = (): LockManagerLike | undefined =>
  (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks;

/** One rotation per origin at a time, through the Web Locks API; a UI without it runs unguarded. */
export const browserRotationLock: RotationLock = async (run) => {
  const locks = lockManager();
  if (locks === undefined) return { held: true, value: await run() };
  return locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) =>
    lock === null ? { held: false } : { held: true, value: await run() },
  );
};

/** Whether a tab of this origin is running a rotation. False when the Web Locks API is missing or its query fails. */
export async function isRotationLockHeld(): Promise<boolean> {
  try {
    const state = await lockManager()?.query();
    return state?.held?.some(({ name }) => name === LOCK_NAME) === true;
  } catch {
    return false;
  }
}

export interface RunOptions {
  /** Aborting stops after the batch in flight; the rotation stays open and can be run again. */
  signal?: AbortSignal;
  onProgress?: (progress: RotationProgress) => void;
  lock?: RotationLock;
}

export interface RotationGrants {
  grants: UiRotationGrant[];
  /** Machines that were granted and get no grant: they ask again after the rotation. */
  withoutGrant: string[];
}

export type RotationOutcome =
  | {
      status: 'done';
      keys: Keys;
      /** The new recovery key, set only on the browser that began the rotation. */
      recoveryKey: string | null;
      unreadable: number;
      granted: string[];
      withoutGrant: string[];
    }
  | { status: 'paused'; unreadable: number }
  | { status: 'busy' };

const isAbort = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

interface PreparedRow {
  row: UiRotationRow | undefined;
  unreadable: number;
}

async function prepareRow(
  table: UiRotationTable,
  source: Record<string, unknown>,
  session: RotationSession,
  taskOfRun: (runId: string) => string | undefined,
): Promise<PreparedRow> {
  if (table === 'note' && source['author'] === 'server') return { row: undefined, unreadable: 0 };
  const openOld = openerFor(session.oldKeys);
  const openNew = openerFor(session.newKeys);
  const alreadyNew = new Set<string>();
  const openEither = async (binding: Binding, value: string): Promise<string | undefined> => {
    const old = await openOld(binding, value);
    if (old !== undefined) return old;
    const current = await openNew(binding, value);
    if (current !== undefined) alreadyNew.add(value);
    return current;
  };
  const seal = sealerFor(session.newKeys);
  const resealed = await resealRow(table, source, { open: openEither, seal, taskOfRun });
  const row: UiRotationRow = {};
  for (const column of ROTATION_ROW_KEYS[table]) {
    const value = source[column];
    if (typeof value !== 'string' && typeof value !== 'number')
      throw new RotationError(`The board sent a ${table} row without its ${column}.`);
    row[column] = value;
  }
  let unreadable = resealed.unreadable.length;
  let columns = 0;
  for (const column of SEALED_ROW_COLUMNS[table]) {
    const value = source[column];
    if (typeof value !== 'string' || column === 'keyRecord') continue;
    const next = resealed.row[column];
    if (typeof next === 'string' && next !== value && !alreadyNew.has(value)) {
      row[column] = next;
      columns += 1;
    }
  }
  if (table === 'machine') {
    const record = source['keyRecord'];
    const name = source['name'];
    if (typeof record === 'string' && typeof name === 'string' && isSafeMachineName(name)) {
      const binding = machineKeyRecordBinding(name);
      const text = await openOld(binding, record);
      if (text !== undefined) {
        row['keyRecord'] = await seal(binding, text);
        columns += 1;
      } else if ((await openNew(binding, record)) === undefined) unreadable += 1;
    }
  }
  return { row: columns === 0 ? undefined : row, unreadable };
}

async function loadRunTasks(
  deps: RotationDeps,
  signal: AbortSignal | undefined,
): Promise<Map<string, string> | 'aborted'> {
  const taskOfRun = new Map<string, string>();
  let cursor: string | null = null;
  do {
    if (isAbort(signal)) return 'aborted';
    const page: { rows: Record<string, unknown>[]; next: string | null } = await deps.transport.query(
      'account.export',
      { table: 'transcript_run', cursor },
      signal,
    );
    for (const { id, taskId } of page.rows)
      if (typeof id === 'string' && typeof taskId === 'string' && isSafeTaskId(taskId)) taskOfRun.set(id, taskId);
    cursor = page.next;
  } while (cursor !== null);
  return taskOfRun;
}

/**
 * The machines the user gave their own key, each with the new data key wrapped to the public key its sealed record names.
 * The record is opened under the new keys, so it must already have been re-sealed; a machine whose record does not open or
 * names another public key than the clear column is left out.
 */
export async function regrantMachines(deps: RotationDeps, session: RotationSession): Promise<RotationGrants> {
  const openNew = openerFor(session.newKeys);
  const grants: UiRotationGrant[] = [];
  const withoutGrant: string[] = [];
  for (const machine of await deps.transport.query('machines.list', undefined)) {
    const { key } = machine;
    if (machine.revokedAt !== null || key?.state !== 'granted' || !isSafeMachineName(machine.name)) continue;
    const text = key.record === null ? undefined : await openNew(machineKeyRecordBinding(machine.name), key.record);
    const publicKey = text === undefined ? undefined : parseMachineKeyRecord(text);
    if (publicKey === undefined || publicKey !== key.publicKey) {
      withoutGrant.push(machine.name);
      continue;
    }
    grants.push({
      name: machine.name,
      publicKey,
      grant: await wrapForMachine({
        owner: deps.owner,
        machine: machine.name,
        keyId: session.newKeys.keyId,
        dataKey: session.newDataKey,
        publicKey,
      }),
    });
  }
  return { grants, withoutGrant };
}

/** Swaps the board to the new key, slots, index and grants in one step, once every table is re-sealed. */
export async function commitRotation(
  deps: RotationDeps,
  session: RotationSession,
  grants: UiRotationGrant[],
): Promise<void> {
  await deps.transport.mutate('keys.rotation.commit', { newKeyId: session.newKeys.keyId, grants });
}

/** Gives the rotation up; the board allows it only before the first row is re-sealed. */
export async function abortRotation(deps: RotationDeps, session: Pick<RotationSession, 'newKeys'>): Promise<void> {
  await deps.transport.mutate('keys.rotation.abort', { newKeyId: session.newKeys.keyId });
}

async function currentRotation(deps: RotationDeps, session: RotationSession): Promise<KeyRotationState> {
  const stored = parseStoredKeys(await deps.transport.query('keys.get', undefined));
  if (stored.rotation === null) throw new RotationError('No key rotation is open on the board.');
  if (stored.rotation.newKeyId !== session.newKeys.keyId)
    throw new RotationError('The open rotation moves to another key than this browser holds.');
  return stored.rotation;
}

/**
 * Re-seals every table from where the board's stored cursor says, then gives the new key to the machines and commits. Each
 * batch is one `keys.rotation.reseal` call that also stores the cursor, so a reload or another browser carries on from the
 * last batch the board took. Stops after the batch in flight when `signal` aborts, and when another tab holds the rotation
 * answers `busy` without touching anything.
 */
export async function runRotation(
  deps: RotationDeps,
  session: RotationSession,
  options: RunOptions = {},
): Promise<RotationOutcome> {
  const { signal, onProgress, lock = browserRotationLock } = options;
  const held = await lock(() => runLocked(deps, session, signal, onProgress));
  return held.held ? held.value : { status: 'busy' };
}

async function runLocked(
  deps: RotationDeps,
  session: RotationSession,
  signal: AbortSignal | undefined,
  onProgress: RunOptions['onProgress'],
): Promise<RotationOutcome> {
  const rotation = await currentRotation(deps, session);
  const summary = await deps.transport.query('account.summary', undefined);
  const counts = ROTATION_TABLES.map((table) => summary[SUMMARY_COUNT[table]]);
  const total = counts.reduce((sum, count) => sum + count, 0);
  let rows = ROTATION_TABLES.reduce(
    (sum, table, index) => sum + (rotation.done.includes(table) ? (counts[index] ?? 0) : 0),
    0,
  );
  let tablesDone = ROTATION_TABLES.filter((table) => rotation.done.includes(table)).length;
  let unreadable = 0;
  const report = (progress: Partial<RotationProgress> & Pick<RotationProgress, 'phase'>): void =>
    onProgress?.({
      table: null,
      tablesDone,
      tablesTotal: ROTATION_TABLES.length,
      tableRows: 0,
      tableTotal: 0,
      rows,
      total,
      unreadable,
      ...progress,
    });

  for (const [index, table] of ROTATION_TABLES.entries()) {
    if (rotation.done.includes(table)) continue;
    let taskOfRun: (runId: string) => string | undefined = () => undefined;
    if (table === 'transcript_event') {
      const runs = await loadRunTasks(deps, signal);
      if (runs === 'aborted') return { status: 'paused', unreadable };
      taskOfRun = (runId) => runs.get(runId);
    }
    const tableTotal = counts[index] ?? 0;
    let tableRows = 0;
    let cursor: string | null = rotation.cursor?.table === table ? rotation.cursor.after : null;
    report({ phase: 'resealing', table, tableTotal });
    do {
      if (isAbort(signal)) return { status: 'paused', unreadable };
      let page: { rows: Record<string, unknown>[]; next: string | null };
      try {
        page = await deps.transport.query('account.export', { table, cursor }, signal);
      } catch (error) {
        if (isAbort(signal)) return { status: 'paused', unreadable };
        throw error;
      }
      const batch: UiRotationRow[] = [];
      for (const source of page.rows) {
        const prepared = await prepareRow(table, source, session, taskOfRun);
        unreadable += prepared.unreadable;
        if (prepared.row !== undefined) batch.push(prepared.row);
      }
      await deps.transport.mutate('keys.rotation.reseal', {
        newKeyId: session.newKeys.keyId,
        table,
        rows: batch,
        cursor: page.next,
      });
      cursor = page.next;
      tableRows += page.rows.length;
      rows += page.rows.length;
      if (cursor === null) tablesDone += 1;
      report({ phase: 'resealing', table, tableRows, tableTotal });
    } while (cursor !== null);
  }

  report({ phase: 'granting' });
  const { grants, withoutGrant } = await regrantMachines(deps, session);
  report({ phase: 'committing' });
  await commitRotation(deps, session, grants);
  disposeRotation(session);
  return {
    status: 'done',
    keys: session.newKeys,
    recoveryKey: session.recoveryKey,
    unreadable,
    granted: grants.map(({ name }) => name),
    withoutGrant,
  };
}

/**
 * The index envelope of an export, ready for the board it is imported into: the same seed, sealed under the importer's keys.
 * `from` holds the file's owner and `to` the importer; the same owner keeps the envelope as it is.
 */
export async function carryIndexEnvelope(envelope: string, from: Keys, to: Keys): Promise<string> {
  if (!isEnvelope(envelope)) throw new KeyError('The index in this file is damaged.');
  if (from.owner === to.owner) return envelope;
  const text = await open(from, 'key.index', 'index', envelope).catch(() => undefined);
  if (text === undefined || parseIndexSeed(text) === undefined)
    throw new KeyError('The index in this file is damaged.');
  return sealerFor(to)(keyIndexBinding(), text);
}
