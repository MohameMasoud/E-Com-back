import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(scryptCb);
const KEY_LENGTH = 64;

/**
 * Hashes a password with Node.js scrypt + unique 16-byte salt.
 * Stored format: "<saltHex>:<derivedKeyHex>"
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(password, salt, KEY_LENGTH)) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}

/**
 * Constant-time password verification preventing timing side-channels.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derived = (await scrypt(password, salt, keyBuffer.length)) as Buffer;
  if (derived.length !== keyBuffer.length) return false;
  return timingSafeEqual(derived, keyBuffer);
}

/**
 * SHA-256 hash for opaque refresh tokens stored in PostgreSQL.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
