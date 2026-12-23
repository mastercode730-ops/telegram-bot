import type { BotManager } from './botManager.js';
import type { Db } from './db.js';
import { buildVars } from './format.js';
import { describeError, sendGroupPost } from './telegram.js';

interface BroadcastRow {
  id: number;
  body: string;
  image_id: number | null;
  voice_id: number | null;
  voice_effect: string;
  buttons: { text: string; url: string }[];
  disable_notification: boolean;
  pin_message: boolean;
}

interface DeliveryRow {
  id: number;
  chat_id: number;
  bot_id: number | null;
  group_title: string;
  is_approved: boolean;
  delivery_idx: number;
}

/**
 * Delivers group broadcasts (immediate or scheduled) across any number of bots and groups.
 * Tracks per-group delivery state in PostgreSQL so restarts resume cleanly without double-posting.
 */
export function createBroadcaster(db: Db, bots: BotManager) {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;
  let stopped = false;
  const inFlight = new Map<number, Promise<void>>();
  const claimedDeliveries = new Set<number>();

  async function processOneImpl(broadcastId: number) {
    const bc = await db.one<BroadcastRow>(
      `SELECT id, body, image_id, voice_id, voice_effect, buttons, disable_notification, pin_message
       FROM broadcasts
       WHERE id = $1 AND deleted_at IS NULL AND status IN ('pending', 'running')`,
      [broadcastId],
    );
    if (!bc) return;

    await db.query(
      `UPDATE broadcasts SET status = 'running', started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1`,
      [bc.id],
    );

    const deliveries = await db.query<DeliveryRow>(
      `SELECT sub.id, sub.chat_id, sub.bot_id, sub.group_title, sub.is_approved, sub.delivery_idx
       FROM (
         SELECT d.id, d.chat_id, COALESCE(d.bot_id, g.bot_id) AS bot_id, g.title AS group_title, g.is_approved, d.status,
                (ROW_NUMBER() OVER (ORDER BY d.id ASC) - 1)::int AS delivery_idx
         FROM broadcast_deliveries d
         JOIN groups g ON g.chat_id = d.chat_id AND g.deleted_at IS NULL
         WHERE d.broadcast_id = $1
       ) sub
       WHERE sub.status = 'pending'
       ORDER BY sub.id ASC`,
      [bc.id],
    );

    for (const d of deliveries) {
      if (stopped) return;
      if (claimedDeliveries.has(d.id)) continue;
      claimedDeliveries.add(d.id);
      try {
        const current = await db.one<{ status: string; bc_status: string; bc_deleted: Date | null }>(
          `SELECT d.status, b.status AS bc_status, b.deleted_at AS bc_deleted
           FROM broadcast_deliveries d
           JOIN broadcasts b ON b.id = d.broadcast_id
           WHERE d.id = $1`,
          [d.id],
        );
        if (!current || current.status !== 'pending' || current.bc_deleted || current.bc_status === 'cancelled') {
          continue;
        }

        if (!d.is_approved) {
          await db.query(
            `UPDATE broadcast_deliveries SET status = 'failed', detail = 'Group is not approved by Super Admin', sent_at = now() WHERE id = $1`,
            [d.id],
          );
          continue;
        }

        const managed = d.bot_id ? bots.get(d.bot_id) : bots.getPrimary();
        if (!managed?.context.api || !managed.context.info) {
          await db.query(
            `UPDATE broadcast_deliveries SET status = 'failed', detail = 'Assigned bot is offline or paused', sent_at = now() WHERE id = $1`,
            [d.id],
          );
          continue;
        }

        try {
          const res = await sendGroupPost(
            db,
            { botId: managed.id, api: managed.context.api, info: managed.context.info },
            d.chat_id,
            {
              body: bc.body,
              imageId: bc.image_id,
              voiceId: bc.voice_id,
              voiceEffect: bc.voice_effect,
              variantIndex: d.delivery_idx,
              buttons: Array.isArray(bc.buttons) ? bc.buttons : [],
              disableNotification: bc.disable_notification,
              pinMessage: bc.pin_message,
            },
            buildVars({}, d.group_title),
          );
          await db.query(
            `UPDATE broadcast_deliveries SET status = 'sent', tg_message_id = $2, detail = NULL, sent_at = now() WHERE id = $1`,
            [d.id, res.messageId],
          );
        } catch (err) {
          await db.query(
            `UPDATE broadcast_deliveries SET status = 'failed', detail = $2, sent_at = now() WHERE id = $1`,
            [d.id, describeError(err).slice(0, 400)],
          );
        }
      } finally {
        claimedDeliveries.delete(d.id);
      }
    }

    const counts = await db.one<{ total: number; sent: number; failed: number; pending: number }>(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE status = 'sent')::int AS sent,
         count(*) FILTER (WHERE status = 'failed')::int AS failed,
         count(*) FILTER (WHERE status = 'pending')::int AS pending
       FROM broadcast_deliveries WHERE broadcast_id = $1`,
      [bc.id],
    );
    const total = counts?.total ?? 0;
    const sent = counts?.sent ?? 0;
    const failed = counts?.failed ?? 0;
    const pending = counts?.pending ?? 0;
    const finalStatus = pending > 0 ? 'running' : total > 0 && sent === 0 && failed > 0 ? 'failed' : 'completed';

    await db.query(
      `UPDATE broadcasts
       SET status = $2, total_groups = $3, sent_count = $4, failed_count = $5,
           completed_at = CASE WHEN $2 IN ('completed', 'failed') THEN now() ELSE completed_at END,
           updated_at = now()
       WHERE id = $1`,
      [bc.id, finalStatus, total, sent, failed],
    );
  }

  function processOne(broadcastId: number): Promise<void> {
    const existing = inFlight.get(broadcastId);
    if (existing) return existing;
    const p = processOneImpl(broadcastId).finally(() => {
      inFlight.delete(broadcastId);
    });
    inFlight.set(broadcastId, p);
    return p;
  }

  async function tick() {
    if (stopped) return;
    const due = await db.query<{ id: number }>(
      `SELECT id FROM broadcasts
       WHERE deleted_at IS NULL
         AND (status = 'running' OR (status = 'pending' AND (scheduled_at IS NULL OR scheduled_at <= now())))
       ORDER BY COALESCE(scheduled_at, created_at) ASC, id ASC
       LIMIT 10`,
    );
    for (const row of due) {
      if (stopped) return;
      await processOne(row.id);
    }
  }

  function kick(): Promise<void> {
    running ??= tick()
      .catch((err) => console.error('Broadcast runner error:', describeError(err)))
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    kick,
    async runOne(id: number) {
      await processOne(id);
    },
    start() {
      stopped = false;
      timer = setInterval(() => void kick(), 5000);
      void kick();
    },
    async drain() {
      await kick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await Promise.all([running, ...inFlight.values()]);
    },
  };
}

export type Broadcaster = ReturnType<typeof createBroadcaster>;
