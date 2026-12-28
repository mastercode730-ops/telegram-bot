import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import type { Update } from 'grammy/types';
import { GrammyError, HttpError } from 'grammy';
import { ZodError } from 'zod';
import { findSession } from './auth.js';
import { createBroadcaster } from './broadcaster.js';
import { adminHasPermission, type AuthAdmin, type Permission } from './rbac.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes, SESSION_COOKIE } from './routes/auth.js';
import { botRoutes } from './routes/bots.js';
import { broadcastRoutes } from './routes/broadcasts.js';
import { callRoutes } from './routes/calls.js';
import { chatRoutes } from './routes/chats.js';
import type { Deps } from './routes/common.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { groupRoutes } from './routes/groups.js';
import { memberRoutes } from './routes/members.js';
import { scheduleRoutes } from './routes/schedules.js';
import { telegramClientRoutes } from './routes/telegramClient.js';
import { templateRoutes } from './routes/templates.js';
import { userRoutes } from './routes/users.js';
import { voiceRoutes } from './routes/voices.js';
import { describeError } from './telegram.js';
import { createTelegramUserManager } from './telegramUserClient.js';

declare module 'fastify' {
  interface FastifyRequest {
    admin?: AuthAdmin;
  }
  interface FastifyContextConfig {
    public?: boolean;
    authenticated?: boolean;
    permission?: Permission;
  }
}

const digest = (s: string) => createHash('sha256').update(s).digest();

export async function buildApp(deps: Deps) {
  const { config, db, bots } = deps;
  const app = Fastify({ trustProxy: config.TRUST_PROXY === 'true', logger: false });

  await app.register(cookie);
  await app.register(multipart);
  await app.register(rateLimit, { global: false });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    // Routes that serve untrusted files set a stricter policy of their own.
    if (!reply.hasHeader('Content-Security-Policy')) {
      if (req.url === '/guide.html' || req.url.startsWith('/guide.html?')) {
        reply.header(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        );
      } else if (req.url.startsWith('/call/')) {
        // Allow Telegram Web / Desktop Mini Apps to embed the self-hosted WebRTC call screen with mic & camera.
        reply.header(
          'Content-Security-Policy',
          "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
        );
        reply.header('Permissions-Policy', 'camera=(self), microphone=(self)');
      } else {
        reply.header(
          'Content-Security-Policy',
          "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        );
      }
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: err.issues[0].message });
    if (err instanceof GrammyError || err instanceof HttpError) {
      return reply.status(502).send({ error: `Telegram: ${describeError(err)}` });
    }
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') {
      const limitLabel = req.url.includes('/chats/') || req.url.includes('/telegram-client/') ? '15 MB' : '5 MB';
      return reply.status(413).send({ error: `The uploaded file must be ${limitLabel} or smaller` });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500 && status !== 503) console.error(`${req.method} ${req.url} failed:`, err);
    if (status === 429) return reply.status(429).send({ error: 'Too many attempts. Please wait a minute.' });
    return reply.status(status).send({ error: status === 500 ? 'Something went wrong on the server' : err.message });
  });

  app.get('/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });

  // Per-bot webhook endpoint + legacy `/telegram/webhook` routing to primary bot.
  const handleWebhook = async (botId: number | null, req: any, reply: any) => {
    const managed = botId !== null ? bots.get(botId) : bots.getPrimary();
    if (!managed || managed.mode !== 'webhook' || !managed.webhookSecret) {
      return reply.status(404).send({ error: 'Not found' });
    }
    const secret = req.headers['x-telegram-bot-api-secret-token'];
    if (typeof secret !== 'string' || !timingSafeEqual(digest(secret), digest(managed.webhookSecret))) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    // A failure returns an error status, so Telegram delivers the update again.
    await managed.handle(req.body as Update);
    return { ok: true };
  };

  app.post('/telegram/webhook', (req, reply) => handleWebhook(null, req, reply));
  app.post('/telegram/webhook/:botId', (req, reply) => {
    const botId = Number((req.params as { botId?: string }).botId);
    if (!Number.isInteger(botId) || botId <= 0) return reply.status(404).send({ error: 'Not found' });
    return handleWebhook(botId, req, reply);
  });

  await app.register(
    async (api) => {
      api.addHook('onRequest', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        // Browsers cannot add this header cross-site without CORS permission, which is never given.
        if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'admin') {
          return reply.status(403).send({ error: 'Request blocked' });
        }
        const cfg = req.routeOptions.config;
        if (cfg.public) return;
        const token = req.cookies[SESSION_COOKIE];
        const urlPath = req.url.split('?')[0];
        const isBackgroundPoll =
          req.headers['x-background-poll'] === '1' ||
          urlPath === '/api/status' ||
          urlPath === '/api/chats/unread' ||
          urlPath === '/api/auth/me';
        req.admin = token
          ? await findSession(db, token, {
              idleMinutes: config.SESSION_IDLE_MINUTES,
              touch: !isBackgroundPoll,
            })
          : undefined;
        if (!req.admin) return reply.status(401).send({ error: 'Your session has expired. Please sign in again.' });
        if (cfg.permission) {
          if (!adminHasPermission(req.admin, cfg.permission)) {
            return reply.status(403).send({ error: 'You do not have permission to perform this action' });
          }
        } else if (!cfg.authenticated && req.admin.role !== 'super_admin') {
          return reply.status(403).send({ error: 'Super Admin access is required for this action' });
        }
      });
      authRoutes(api, deps);
      auditRoutes(api, deps);
      botRoutes(api, deps);
      broadcastRoutes(api, deps, deps.broadcaster ?? createBroadcaster(db, bots));
      callRoutes(api, deps);
      userRoutes(api, deps);
      dashboardRoutes(api, deps);
      groupRoutes(api, deps);
      templateRoutes(api, deps);
      memberRoutes(api, deps);
      chatRoutes(api, deps);
      scheduleRoutes(api, deps);
      voiceRoutes(api, deps);
      telegramClientRoutes(api, deps, deps.tgUsers ?? createTelegramUserManager(db, config));
    },
    { prefix: '/api' },
  );

  const serveWeb = existsSync(config.WEB_DIST);
  const indexHtmlPath = path.join(config.WEB_DIST, 'index.html');
  const webVersion =
    serveWeb && existsSync(indexHtmlPath)
      ? createHash('sha256').update(readFileSync(indexHtmlPath)).digest('hex').slice(0, 12)
      : 'dev';

  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/')) {
      reply.header('x-web-version', webVersion);
    } else if (req.url === '/' || req.url === '/index.html' || !req.url.startsWith('/assets/')) {
      reply.header('cache-control', 'no-store');
    }
    return payload;
  });

  if (serveWeb) await app.register(fastifyStatic, { root: config.WEB_DIST });
  app.setNotFoundHandler((req, reply) => {
    if (serveWeb && req.method === 'GET' && !req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not found' });
  });

  return app;
}
