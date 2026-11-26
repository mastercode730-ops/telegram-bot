import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  hashPassword,
  SESSION_DAYS,
  verifyPassword,
} from '../auth.js';
import { ApiError, type Deps } from './common.js';

export const SESSION_COOKIE = 'session';

export function authRoutes(app: FastifyInstance, { db, config }: Deps) {
  app.post(
    '/auth/login',
    { config: { public: true, rateLimit: { max: 8, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { username, password } = z
        .object({ username: z.string().max(100), password: z.string().max(200) })
        .parse(req.body);
      const admin = await db.one<{ id: number; username: string; password_hash: string }>(
        'SELECT * FROM admins WHERE username = $1',
        [username],
      );
      // Hash even for unknown users so response time does not reveal which usernames exist.
      const ok = admin
        ? await verifyPassword(password, admin.password_hash)
        : (await hashPassword(password), false);
      if (!admin || !ok) throw new ApiError(401, 'Wrong username or password');
      reply.setCookie(SESSION_COOKIE, await createSession(db, admin.id), {
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        secure: config.cookieSecure,
        maxAge: SESSION_DAYS * 86400,
      });
      return { username: admin.username };
    },
  );

  app.post('/auth/logout', async (req, reply) => {
    await deleteSession(db, req.cookies[SESSION_COOKIE]!);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => ({ username: req.admin!.username }));

  app.post('/auth/password', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { currentPassword, newPassword } = z
      .object({
        currentPassword: z.string().max(200),
        newPassword: z.string().min(8, 'The new password needs at least 8 characters').max(200),
      })
      .parse(req.body);
    const row = await db.one<{ password_hash: string }>('SELECT password_hash FROM admins WHERE id = $1', [
      req.admin!.id,
    ]);
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      throw new ApiError(400, 'The current password is wrong');
    }
    await db.query('UPDATE admins SET password_hash = $2 WHERE id = $1', [req.admin!.id, await hashPassword(newPassword)]);
    await deleteOtherSessions(db, req.admin!.id, req.cookies[SESSION_COOKIE]!);
    return { ok: true };
  });
}
