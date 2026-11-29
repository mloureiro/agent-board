import { CryptoError, deriveKeys, fromBase64Url, toBase64Url } from './crypto.mts';

const PRIVATE_PREFIX = 'abp1_';
const PUBLIC_PREFIX = 'abq1.';
const GRANT_PREFIX = 'abg1.';
const POINT_BYTES = 65;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PRIVATE_BYTES = 512;
const GRANT_BYTES = POINT_BYTES + NONCE_BYTES + KEY_BYTES + TAG_BYTES;
const FINGERPRINT_BYTES = 10;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const HKDF_SALT = utf8('agent-board/v1/salt');
const GRANT_INFO = utf8('agent-board/v1/machine-grant');
const FINGERPRINT_DOMAIN = utf8('agent-board/v1/machine-key\0');

export interface MachineKey {
  privateKey: Uint8Array;
  publicKey: string;
}

export interface GrantContext {
  owner: string;
  machine: string;
  keyId: string;
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

function assertNoNul(value: string, what: string): void {
  if (value.includes('\0')) throw new CryptoError(`${what} must not contain a NUL character`);
}

function grantAdditionalData({ owner, machine, keyId }: GrantContext): Uint8Array<ArrayBuffer> {
  assertNoNul(owner, 'owner');
  assertNoNul(machine, 'machine');
  assertNoNul(keyId, 'key id');
  return utf8(`v1\0machine-grant\0${owner}\0${machine}\0${keyId}`);
}

function publicPoint(publicKey: string): Uint8Array<ArrayBuffer> {
  if (!publicKey.startsWith(PUBLIC_PREFIX))
    throw new CryptoError(`a machine public key starts with "${PUBLIC_PREFIX}"`);
  const bytes = fromBase64Url(publicKey.slice(PUBLIC_PREFIX.length));
  if (bytes === null || bytes.length !== POINT_BYTES || bytes[0] !== 0x04)
    throw new CryptoError('the machine public key is malformed');
  return bytes;
}

type CryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

async function importPublic(point: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  try {
    return await globalThis.crypto.subtle.importKey('raw', point, CURVE, true, []);
  } catch {
    throw new CryptoError('the machine public key is not a point on the P-256 curve');
  }
}

async function importPrivate(privateKey: Uint8Array): Promise<CryptoKey> {
  try {
    return await globalThis.crypto.subtle.importKey('pkcs8', Uint8Array.from(privateKey), CURVE, true, ['deriveBits']);
  } catch {
    throw new CryptoError('the machine private key is malformed');
  }
}

async function wrappingKey(shared: ArrayBuffer): Promise<CryptoKey> {
  const { subtle } = globalThis.crypto;
  const master = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: GRANT_INFO },
    master,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function generateMachineKey(): Promise<MachineKey> {
  const { subtle } = globalThis.crypto;
  const pair = await subtle.generateKey(CURVE, true, ['deriveBits']);
  const privateKey = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  const point = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { privateKey, publicKey: PUBLIC_PREFIX + toBase64Url(point) };
}

export function encodeMachinePrivateKey(privateKey: Uint8Array): string {
  if (privateKey.length === 0 || privateKey.length > MAX_PRIVATE_BYTES)
    throw new CryptoError('the machine private key is malformed');
  return PRIVATE_PREFIX + toBase64Url(privateKey);
}

export function decodeMachinePrivateKey(text: string): Uint8Array {
  if (!text.startsWith(PRIVATE_PREFIX)) throw new CryptoError(`a machine private key starts with "${PRIVATE_PREFIX}"`);
  const bytes = fromBase64Url(text.slice(PRIVATE_PREFIX.length));
  if (bytes === null || bytes.length === 0 || bytes.length > MAX_PRIVATE_BYTES)
    throw new CryptoError('the machine private key is malformed');
  return bytes;
}

export async function publicKeyOf(privateKey: Uint8Array): Promise<string> {
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', await importPrivate(privateKey));
  const x = jwk.x === undefined ? null : fromBase64Url(jwk.x);
  const y = jwk.y === undefined ? null : fromBase64Url(jwk.y);
  if (x === null || y === null || x.length !== KEY_BYTES || y.length !== KEY_BYTES)
    throw new CryptoError('the machine private key is malformed');
  const point = new Uint8Array(POINT_BYTES);
  point[0] = 0x04;
  point.set(x, 1);
  point.set(y, 1 + KEY_BYTES);
  return PUBLIC_PREFIX + toBase64Url(point);
}

export function isMachinePublicKey(value: string): boolean {
  try {
    publicPoint(value);
    return true;
  } catch {
    return false;
  }
}

export async function isMachinePublicKeyOnCurve(value: string): Promise<boolean> {
  try {
    await importPublic(publicPoint(value));
    return true;
  } catch {
    return false;
  }
}

export async function machineKeyFingerprint(publicKey: string): Promise<string> {
  const point = publicPoint(publicKey);
  const input = new Uint8Array(FINGERPRINT_DOMAIN.length + point.length);
  input.set(FINGERPRINT_DOMAIN);
  input.set(point, FINGERPRINT_DOMAIN.length);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', input)).subarray(0, FINGERPRINT_BYTES);
  let bits = 0;
  let acc = 0;
  let text = '';
  for (const byte of digest) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += CROCKFORD[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  return text.replace(/(.{4})(?=.)/g, '$1-');
}

export async function wrapForMachine(
  input: GrantContext & { dataKey: Uint8Array; publicKey: string },
): Promise<string> {
  const { subtle } = globalThis.crypto;
  if (input.dataKey.length !== KEY_BYTES) throw new CryptoError(`data key must be ${KEY_BYTES} bytes`);
  const additionalData = grantAdditionalData(input);
  const recipient = await importPublic(publicPoint(input.publicKey));
  const ephemeral = await subtle.generateKey(CURVE, true, ['deriveBits']);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: recipient }, ephemeral.privateKey, 256);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData, tagLength: TAG_BYTES * 8 },
      await wrappingKey(shared),
      Uint8Array.from(input.dataKey),
    ),
  );
  const point = new Uint8Array(await subtle.exportKey('raw', ephemeral.publicKey));
  const out = new Uint8Array(GRANT_BYTES);
  out.set(point);
  out.set(nonce, POINT_BYTES);
  out.set(sealed, POINT_BYTES + NONCE_BYTES);
  return GRANT_PREFIX + toBase64Url(out);
}

export async function unwrapForMachine(
  input: GrantContext & { privateKey: Uint8Array; grant: string },
): Promise<Uint8Array> {
  const { subtle } = globalThis.crypto;
  const additionalData = grantAdditionalData(input);
  const bytes = input.grant.startsWith(GRANT_PREFIX) ? fromBase64Url(input.grant.slice(GRANT_PREFIX.length)) : null;
  if (bytes === null || bytes.length !== GRANT_BYTES) throw new CryptoError('not a machine key grant');
  const ephemeral = await importPublic(bytes.slice(0, POINT_BYTES));
  const shared = await subtle.deriveBits(
    { name: 'ECDH', public: ephemeral },
    await importPrivate(input.privateKey),
    256,
  );
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: bytes.subarray(POINT_BYTES, POINT_BYTES + NONCE_BYTES),
          additionalData,
          tagLength: TAG_BYTES * 8,
        },
        await wrappingKey(shared),
        bytes.subarray(POINT_BYTES + NONCE_BYTES),
      ),
    );
  } catch {
    throw new CryptoError('the grant does not open: wrong machine key, owner, machine or key id, or damaged data');
  }
  if (plain.length !== KEY_BYTES) throw new CryptoError('the grant holds a key of the wrong length');
  if ((await deriveKeys(plain, input.owner)).keyId !== input.keyId)
    throw new CryptoError('the granted key is not the key the grant names');
  return plain;
}

export function isMachineGrant(value: string): boolean {
  if (!value.startsWith(GRANT_PREFIX)) return false;
  const bytes = fromBase64Url(value.slice(GRANT_PREFIX.length));
  return bytes !== null && bytes.length === GRANT_BYTES;
}
