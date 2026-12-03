import { GrammyError } from 'grammy';
import type { Db } from './db.js';
import { buildVars } from './format.js';
import { addLog, setMemberBotReachability } from './store.js';
import { describeError, sendTemplate, sendText, sendVoiceMessage, type BotContext, type TemplateRow } from './telegram.js';

interface ScheduleRow {
  id: number;
  chat_id: number;
  template_id: number | null;
  custom_text: string;
  voice_id: number | null;
  voice_effect: string;
  scheduled_at: Date;
  repeat_mode: 'once' | 'daily';
  created_by_admin_id: number | null;
}

interface Recipient {
  telegram_id: number;
  first_name: string;
  last_name: string | null;
  username: string | null;
}

/**
 * Executes due scheduled group broadcasts for a single bot from `scheduled_messages`.
 * Uses `scheduled_deliveries` so a restart mid-broadcast resumes without sending duplicates.
 */
export function createScheduler(db: Db, botId: number, bot: BotContext) {
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | null = null;
  let stopped = false;

  async function processDue() {
    if (stopped || !bot.api || !bot.info) return;
    while (!stopped) {
      const next = await db.one<ScheduleRow>(
        `SELECT id, chat_id, template_id, custom_text, voice_id, voice_effect, scheduled_at, repeat_mode, created_by_admin_id
         FROM scheduled_messages
         WHERE bot_id = $1 AND status = 'pending' AND deleted_at IS NULL AND scheduled_at <= $2
         ORDER BY scheduled_at ASC, id ASC LIMIT 1`,
        [botId, new Date()],
      );
      if (!next) return;
      await runSchedule(next);
    }
  }

  async function runSchedule(job: ScheduleRow) {
    const claimed = await db.query(
      `UPDATE scheduled_messages SET status = 'running', started_at = COALESCE(started_at, now()), updated_at = now()
       WHERE id = $1 AND status = 'pending' AND deleted_at IS NULL RETURNING id`,
      [job.id],
    );
    if (!claimed.length) return;

    const fail = async (message: string) => {
      await db.query(
        `UPDATE scheduled_messages SET status = 'failed', error = $2, completed_at = now(), updated_at = now() WHERE id = $1`,
        [job.id, message],
      );
    };

    const group = await db.one<{ title: string; is_approved: boolean }>(
      'SELECT title, is_approved FROM groups WHERE chat_id = $1 AND deleted_at IS NULL',
      [job.chat_id],
    );
    if (!group) return fail('Target group was removed from the portal');
    if (!group.is_approved) return fail('Target group is not approved by a Super Admin');

    let template: TemplateRow | undefined;
    if (job.template_id !== null) {
      template = await db.one<TemplateRow>('SELECT * FROM templates WHERE id = $1 AND deleted_at IS NULL', [
        job.template_id,
      ]);
      if (!template) return fail('Selected template was removed from the portal');
    } else if (!job.custom_text.trim() && job.voice_id === null) {
      return fail('Schedule has no template, message text, or voice note');
    }

    const recipients = await db.query<Recipient>(
      `SELECT m.telegram_id, m.first_name, m.last_name, m.username
       FROM memberships x
       JOIN members m ON m.telegram_id = x.telegram_id
       LEFT JOIN member_bots mb ON mb.bot_id = $2 AND mb.telegram_id = m.telegram_id
       WHERE x.chat_id = $1
         AND x.status = 'joined'
         AND x.deleted_at IS NULL
         AND m.deleted_at IS NULL
         AND COALESCE(mb.reachability, m.reachability) = 'reachable'
       ORDER BY m.telegram_id ASC`,
      [job.chat_id, botId],
    );

    const already = new Set(
      (
        await db.query<{ telegram_id: number }>('SELECT telegram_id FROM scheduled_deliveries WHERE schedule_id = $1', [
          job.id,
        ])
      ).map((r) => Number(r.telegram_id)),
    );

    await db.query('UPDATE scheduled_messages SET total_recipients = $2, updated_at = now() WHERE id = $1', [
      job.id,
      recipients.length,
    ]);

    for (const member of recipients) {
      if (stopped) return;
      if (already.has(Number(member.telegram_id))) continue;

      const state = await db.one<{ status: string; deleted_at: Date | null }>(
        'SELECT status, deleted_at FROM scheduled_messages WHERE id = $1',
        [job.id],
      );
      if (!state || state.deleted_at || state.status === 'cancelled') return;

      const vars = buildVars(member, group.title);
      try {
        if (template) {
          await sendTemplate(
            db,
            { botId, api: bot.api!, info: bot.info! },
            member.telegram_id,
            template,
            vars,
            'scheduled',
          );
          if (job.voice_id !== null) {
            await sendVoiceMessage(
              db,
              { botId, api: bot.api!, info: bot.info! },
              member.telegram_id,
              job.voice_id,
              { source: 'scheduled', voiceEffect: job.voice_effect, groupChatId: job.chat_id },
            );
          }
        } else if (job.voice_id !== null) {
          await sendVoiceMessage(
            db,
            { botId, api: bot.api!, info: bot.info! },
            member.telegram_id,
            job.voice_id,
            {
              source: 'scheduled',
              captionBody: job.custom_text,
              vars,
              voiceEffect: job.voice_effect,
              groupChatId: job.chat_id,
            },
          );
        } else {
          await sendText(db, botId, bot.api!, member.telegram_id, 'scheduled', job.custom_text, vars);
        }
        await db.query(
          `INSERT INTO scheduled_deliveries (schedule_id, telegram_id, status) VALUES ($1, $2, 'sent') ON CONFLICT DO NOTHING`,
          [job.id, member.telegram_id],
        );
        await addLog(db, {
          botId,
          telegramId: member.telegram_id,
          chatId: job.chat_id,
          template: template ?? null,
          kind: 'scheduled',
          status: 'sent',
        });
      } catch (err) {
        const detail = describeError(err);
        if (err instanceof GrammyError && err.error_code === 403 && /blocked/i.test(err.description)) {
          await setMemberBotReachability(db, botId, member.telegram_id, 'blocked');
        }
        await db.query(
          `INSERT INTO scheduled_deliveries (schedule_id, telegram_id, status, detail)
           VALUES ($1, $2, 'failed', $3) ON CONFLICT DO NOTHING`,
          [job.id, member.telegram_id, detail],
        );
        await addLog(db, {
          botId,
          telegramId: member.telegram_id,
          chatId: job.chat_id,
          template: template ?? null,
          kind: 'scheduled',
          status: 'failed',
          detail,
        });
      }

      const counts = await db.one<{ sent: number; failed: number }>(
        `SELECT
           count(*) FILTER (WHERE status = 'sent')::int AS sent,
           count(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM scheduled_deliveries WHERE schedule_id = $1`,
        [job.id],
      );
      await db.query(
        'UPDATE scheduled_messages SET sent_count = $2, failed_count = $3, updated_at = now() WHERE id = $1',
        [job.id, counts?.sent ?? 0, counts?.failed ?? 0],
      );
    }

    const counts = await db.one<{ sent: number; failed: number }>(
      `SELECT
         count(*) FILTER (WHERE status = 'sent')::int AS sent,
         count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM scheduled_deliveries WHERE schedule_id = $1`,
      [job.id],
    );
    await db.query(
      `UPDATE scheduled_messages
       SET status = 'completed', sent_count = $2, failed_count = $3, completed_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'running'`,
      [job.id, counts?.sent ?? 0, counts?.failed ?? 0],
    );

    if (job.repeat_mode === 'daily') {
      const nextAt = new Date(job.scheduled_at.getTime());
      const nowMs = Date.now();
      do {
        nextAt.setTime(nextAt.getTime() + 24 * 60 * 60_000);
      } while (nextAt.getTime() <= nowMs);

      await db.query(
        `INSERT INTO scheduled_messages (bot_id, chat_id, template_id, custom_text, voice_id, voice_effect, scheduled_at, repeat_mode, created_by_admin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'daily', $8)`,
        [botId, job.chat_id, job.template_id, job.custom_text, job.voice_id, job.voice_effect, nextAt, job.created_by_admin_id],
      );
    }
  }

  function kick(): Promise<void> {
    active ??= processDue()
      .catch((err) => console.error('Scheduler error:', describeError(err)))
      .finally(() => {
        active = null;
      });
    return active;
  }

  return {
    kick,
    async start() {
      stopped = false;
      await db
        .query(
          `UPDATE scheduled_messages SET status = 'pending', updated_at = now()
           WHERE bot_id = $1 AND status = 'running' AND deleted_at IS NULL`,
          [botId],
        )
        .catch(() => {});
      timer = setInterval(() => void kick(), 5000);
      void kick();
    },
    async drain() {
      await kick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await active;
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
