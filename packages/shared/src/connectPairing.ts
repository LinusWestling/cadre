import { APP_SLUG } from './app.ts';

/**
 * What the QR carries and what both sides derive from it. The relay sees the join credential, the two public peer
 * IDs and the proof. Never log, copy or put the secret in a URL. WebCrypto only, so it runs in Node and WKWebView.
 */
export interface ConnectQr {
  /** The account's object on the relay, 64 lowercase hex. */
  object: string;
  /** The desktop's peer ID for this phone. */
  desktop: string;
  /** 32 random bytes. */
  secret: Uint8Array;
}

export interface ConnectPairingKeys {
  /** The secret part of the join credential, base64url. */
  join: string;
  /** Key of the proof that binds both peer IDs to the QR. */
  pin: Uint8Array;
  /** The eight digits the phone sends in its `hello`. Nobody types them. */
  code: string;
}

const PREFIX = `${APP_SLUG}-connect`;
const OBJECT = /^[a-f0-9]{64}$/;
const PEER = /^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/;
/** 32 bytes as unpadded base64url. */
const SECRET = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const CREDENTIAL = /^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/;
const ascii = (text: string) => new TextEncoder().encode(text);

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function fromBase64Url(text: string): Uint8Array {
  const raw = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const hmacKey = (key: Uint8Array) =>
  crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);

async function hmac(key: Uint8Array, text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(key), ascii(text)));
}

const proofText = (object: string, desktop: string, phone: string) => `${object}|${desktop}|${phone}`;

/** Session, recovery code, join credential and phone session all look like this. */
export const isConnectCredential = (value: unknown): value is string =>
  typeof value === 'string' && CREDENTIAL.test(value);

/** The account a credential belongs to. */
export const connectObject = (credential: string): string => credential.slice(0, 64);

export function newConnectSecret(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export function buildConnectQr({ object, desktop, secret }: ConnectQr): string {
  if (!OBJECT.test(object) || !PEER.test(desktop) || secret.length !== 32)
    throw new Error('Invalid Connect QR');
  return `${PREFIX}:2:${object}:${desktop}:${toBase64Url(secret)}`;
}

/** Null for every text that is not a complete version 2 QR. */
export function parseConnectQr(text: string): ConnectQr | null {
  if (text.length > 256) return null;
  const [prefix, version, object = '', desktop = '', secret = '', extra] = text.split(':');
  if (prefix !== PREFIX || version !== '2' || extra !== undefined) return null;
  if (!OBJECT.test(object) || !PEER.test(desktop) || !SECRET.test(secret)) return null;
  return { object, desktop, secret: fromBase64Url(secret) };
}

export async function deriveConnectPairing(secret: Uint8Array): Promise<ConnectPairingKeys> {
  if (secret.length !== 32) throw new Error('Invalid Connect secret');
  const [join, pin, code] = await Promise.all([
    hmac(secret, `${PREFIX}/v2/join`),
    hmac(secret, `${PREFIX}/v2/pin`),
    hmac(secret, `${PREFIX}/v2/code`),
  ]);
  const digits = new DataView(code.buffer).getUint32(0) % 100_000_000;
  return { join: toBase64Url(join), pin, code: String(digits).padStart(8, '0') };
}

/** The bearer the phone presents to `join`. */
export const connectJoinCredential = (object: string, join: string): string => `${object}.${join}`;

/** What `invite` tells the relay about the join credential: hex SHA-256 of its secret part, as text. */
export async function connectJoinDigest(join: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', ascii(join)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The phone's proof that it read the QR this desktop shows. */
export async function connectMac(
  pin: Uint8Array,
  object: string,
  desktop: string,
  phone: string,
): Promise<string> {
  return toBase64Url(await hmac(pin, proofText(object, desktop, phone)));
}

/** WebCrypto compares in constant time. Everything malformed is simply not a proof. */
export async function verifyConnectMac(
  pin: Uint8Array,
  object: string,
  desktop: string,
  phone: string,
  mac: string,
): Promise<boolean> {
  if (!SECRET.test(mac) || !PEER.test(phone)) return false;
  return crypto.subtle.verify(
    'HMAC',
    await hmacKey(pin),
    new Uint8Array(fromBase64Url(mac)),
    ascii(proofText(object, desktop, phone)),
  );
}
