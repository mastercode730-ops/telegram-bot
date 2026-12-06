import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import type { AuthAdmin } from './rbac.js';

export const DEFAULT_SESSION_HOURS = 8;
export const DEFAULT_SESSION_IDLE_MINUTES = 120;

const derive = (password: string, salt: Buffer, length: number) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, length, (err, key) => (err ? reject(err) : resolve(key)));
  });

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, key] = stored.split(':');
  const expected = Buffer.from(key, 'hex');
  const actual = await derive(password, Buffer.from(salt, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: Db, adminId: number, hours = DEFAULT_SESSION_HOURS) {
  const token = randomBytes(32).toString('base64url');
  await db.query('DELETE FROM sessions WHERE expires_at < now()');
  await db.query(
    `INSERT INTO sessions (token_hash, admin_id, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now(), now() + make_interval(hours => $3))`,
    [sha256(token), adminId, hours],
  );
  return token;
}

export async function findSession(
  db: Db,
  token: string,
  opts: { idleMinutes?: number; touch?: boolean } = {},
): Promise<AuthAdmin | undefined> {
  const idleMinutes = opts.idleMinutes ?? DEFAULT_SESSION_IDLE_MINUTES;
  const hash = sha256(token);
  const row = await db.one<AuthAdmin>(
    `SELECT a.id, a.username, a.role, a.max_groups, a.can_view_member_details, a.can_schedule_messages, a.can_broadcast_groups, a.can_manage_group_templates, a.telegram_id, a.telegram_username
     FROM sessions s JOIN admins a ON a.id = s.admin_id
     WHERE s.token_hash = $1
       AND s.expires_at > now()
       AND s.last_seen_at > now() - make_interval(mins => $2)
       AND a.deleted_at IS NULL`,
    [hash, idleMinutes],
  );
  if (!row) return undefined;
  if (opts.touch) {
    // Only refresh idle timer for real user actions (not background polling).
    await db.query(`UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1 AND last_seen_at < now() - interval '30 seconds'`, [
      hash,
    ]);
  }
  return row;
}

export const deleteSession = (db: Db, token: string) =>
  db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);

export const deleteOtherSessions = (db: Db, adminId: number, keep: string) =>
  db.query('DELETE FROM sessions WHERE admin_id = $1 AND token_hash <> $2', [adminId, sha256(keep)]);

export const deleteUserSessions = (db: Db, adminId: number) =>
  db.query('DELETE FROM sessions WHERE admin_id = $1', [adminId]);

/** Creates the first Super Admin account from the environment. Existing active accounts are never overwritten. */
export async function ensureAdmin(db: Db, username: string, password: string) {
  if (await db.one('SELECT 1 FROM admins WHERE deleted_at IS NULL LIMIT 1')) return;
  if (password.length < 8) {
    throw new Error('No admin account yet. Set ADMIN_PASSWORD (8+ characters) in .env, or run: npm run setup');
  }
  await db.query(
    `INSERT INTO admins (username, password_hash, role, max_groups, can_view_member_details, can_schedule_messages, can_broadcast_groups, can_manage_group_templates)
     VALUES ($1, $2, 'super_admin', 1, true, true, true, true)`,
    [username, await hashPassword(password)],
  );
}
