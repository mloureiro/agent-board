// How a user's data key is stored on the server: one wrapped copy per way of unlocking it. The server keeps the slots
// and cannot open them; the browser opens one with a passphrase or a recovery key.
import { ContractError, rejectUnknownKeys } from './contract.mts';
import { isEnvelope, isWrappedKey } from './crypto.mts';
import { isRecord } from './guards.mts';

// Bounds on what a stored slot may ask a client to compute. The intended parameters are m = 65536 (64 MiB), t = 3, p = 1;
// the maxima leave room to raise them later but stop a hostile value from making a browser allocate gigabytes.
export const KDF_LIMITS = {
  m: { min: 8192, max: 262_144 },
  t: { min: 1, max: 10 },
  p: { min: 1, max: 4 },
} as const;
export const MAX_KEY_SLOTS = 4;

export interface PassphraseSlot {
  kind: 'passphrase';
  kdf: 'argon2id';
  // Memory in KiB, passes and lanes.
  m: number;
  t: number;
  p: number;
  // base64url, 16 to 64 bytes.
  salt: string;
  wrapped: string;
}

export interface RecoverySlot {
  kind: 'recovery';
  wrapped: string;
}

export type KeySlot = PassphraseSlot | RecoverySlot;

export interface KeySetup {
  keyId: string;
  slots: KeySlot[];
}

// What a machine and a UI are told while a data-key rotation is open: a machine answers 503 with this text, a UI mutation
// outside the rotation procedures is refused with it.
export const KEY_ROTATION_REFUSAL = 'board key rotation in progress';
// The header a machine's 503 refusal carries, so a client tells a rotation from any other outage.
export const ROTATING_HEADER = 'x-board-rotating';

export interface KeyRotationCursor {
  table: string;
  // The export cursor of the page after the last one applied, which the next page starts from.
  after: string;
}

// An open rotation as a UI reads it: the key it moves to, the slots the new passphrase and recovery key open, and how far
// the re-seal got. The index envelope stays on the server until the commit.
export interface KeyRotationState {
  newKeyId: string;
  startedAt: string;
  slots: KeySlot[];
  done: string[];
  cursor: KeyRotationCursor | null;
}

// What `keys.get` answers: the key, and what a rotation left or has open.
export interface StoredKeys extends KeySetup {
  previousKeyId: string | null;
  // The sealed seed of the blind-index key, once a rotation carried it over; null on a board that never rotated.
  index: string | null;
  rotation: KeyRotationState | null;
}

// 16 bytes are 22 base64url characters, 64 bytes are 86.
const SALT = /^[A-Za-z0-9_-]{22,86}$/;
const KEY_ID = /^[0-9a-f]{16}$/;

function bounded(obj: Record<string, unknown>, key: 'm' | 't' | 'p', what: string): number {
  const value = obj[key];
  const { min, max } = KDF_LIMITS[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new ContractError(`${what}.${key} must be a whole number from ${min} to ${max}`);
  return value;
}

function wrapped(obj: Record<string, unknown>, what: string): string {
  const value = obj['wrapped'];
  if (typeof value !== 'string' || !isWrappedKey(value))
    throw new ContractError(`${what}.wrapped is not a wrapped key`);
  return value;
}

function parseSlot(value: unknown, what: string): KeySlot {
  if (!isRecord(value)) throw new ContractError(`${what} must be a JSON object`);
  if (value['kind'] === 'recovery') {
    rejectUnknownKeys(value, ['kind', 'wrapped'], what);
    return { kind: 'recovery', wrapped: wrapped(value, what) };
  }
  if (value['kind'] !== 'passphrase') throw new ContractError(`${what}.kind must be "passphrase" or "recovery"`);
  rejectUnknownKeys(value, ['kind', 'kdf', 'm', 't', 'p', 'salt', 'wrapped'], what);
  if (value['kdf'] !== 'argon2id') throw new ContractError(`${what}.kdf must be "argon2id"`);
  const salt = value['salt'];
  if (typeof salt !== 'string' || !SALT.test(salt))
    throw new ContractError(`${what}.salt must be 16 to 64 bytes as base64url`);
  return {
    kind: 'passphrase',
    kdf: 'argon2id',
    m: bounded(value, 'm', what),
    t: bounded(value, 't', what),
    p: bounded(value, 'p', what),
    salt,
    wrapped: wrapped(value, what),
  };
}

export function isKeyId(value: unknown): value is string {
  return typeof value === 'string' && KEY_ID.test(value);
}

export function parseKeyId(value: unknown): string {
  if (!isKeyId(value)) throw new ContractError('keyId must be 16 lower-case hex characters');
  return value;
}

// One to four slots, at most one per kind, and a passphrase slot among them.
export function parseKeySlots(value: unknown): KeySlot[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEY_SLOTS)
    throw new ContractError(`slots must be a list of 1 to ${MAX_KEY_SLOTS} slots`);
  const slots = value.map((slot, i) => parseSlot(slot, `slots[${i}]`));
  const kinds = slots.map((slot) => slot.kind);
  if (new Set(kinds).size !== kinds.length) throw new ContractError('slots may hold at most one slot of each kind');
  if (!kinds.includes('passphrase')) throw new ContractError('slots need a passphrase slot');
  return slots;
}

export function parseKeySetup(value: unknown): KeySetup {
  if (!isRecord(value)) throw new ContractError('key setup must be a JSON object');
  rejectUnknownKeys(value, ['keyId', 'slots'], 'key setup');
  return { keyId: parseKeyId(value['keyId']), slots: parseKeySlots(value['slots']) };
}

const MAX_ROTATION_TABLES = 32;

function parseRotationState(value: unknown): KeyRotationState {
  if (!isRecord(value)) throw new ContractError('rotation must be a JSON object');
  rejectUnknownKeys(value, ['newKeyId', 'startedAt', 'slots', 'done', 'cursor'], 'rotation');
  const { startedAt, done, cursor } = value;
  if (typeof startedAt !== 'string' || startedAt.length > 64)
    throw new ContractError('rotation.startedAt must be a time');
  if (
    !Array.isArray(done) ||
    done.length > MAX_ROTATION_TABLES ||
    !done.every((table): table is string => typeof table === 'string' && table.length <= 64)
  )
    throw new ContractError('rotation.done must be a list of table names');
  let parsedCursor: KeyRotationCursor | null = null;
  if (cursor !== null) {
    if (!isRecord(cursor)) throw new ContractError('rotation.cursor must be null or a JSON object');
    rejectUnknownKeys(cursor, ['table', 'after'], 'rotation.cursor');
    const { table, after } = cursor;
    if (typeof table !== 'string' || table.length > 64 || typeof after !== 'string' || after.length > 1024)
      throw new ContractError('rotation.cursor must name a table and a position');
    parsedCursor = { table, after };
  }
  return {
    newKeyId: parseKeyId(value['newKeyId']),
    startedAt,
    slots: parseKeySlots(value['slots']),
    done,
    cursor: parsedCursor,
  };
}

// What `keys.get` stored: the key setup, and the rotation fields a server before key rotation does not send.
export function parseStoredKeys(value: unknown): StoredKeys {
  if (!isRecord(value)) throw new ContractError('keys must be a JSON object');
  const { previousKeyId, index, rotation, ...setup } = value;
  const { keyId, slots } = parseKeySetup(setup);
  if (previousKeyId !== undefined && previousKeyId !== null && !isKeyId(previousKeyId))
    throw new ContractError('previousKeyId must be null or a key id');
  if (index !== undefined && index !== null && (typeof index !== 'string' || !isEnvelope(index)))
    throw new ContractError('index must be null or an encrypted value');
  return {
    keyId,
    slots,
    previousKeyId: previousKeyId ?? null,
    index: index ?? null,
    rotation: rotation === undefined || rotation === null ? null : parseRotationState(rotation),
  };
}
