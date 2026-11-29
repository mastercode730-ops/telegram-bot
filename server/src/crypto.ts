import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** Derives a 32-byte AES-256 key from the configured server secret. */
function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(`telegram-welcome-bot:${secret}`).digest();
}

export function encryptToken(token: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const enc = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

export function decryptToken(stored: string, secret: string): string {
  if (!stored.startsWith('v1:')) return stored;
  const parts = stored.split(':');
  if (parts.length !== 4) throw new Error('Invalid encrypted bot token');
  const [, ivStr, tagStr, dataStr] = parts;
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(ivStr, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagStr, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataStr, 'base64url')), decipher.final()]).toString('utf8');
}

export function maskToken(token: string): string {
  if (token.length <= 12) return '••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}
