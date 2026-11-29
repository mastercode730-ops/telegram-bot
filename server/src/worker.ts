import { GrammyError } from 'grammy';
import type { Db } from './db.js';
import { buildVars } from './format.js';
import { addLog, markJoined } from './store.js';
import { describeError, retryDelay, sendTemplate, type BotContext, type TemplateRow } from './telegram.js';

/** Telegram allows messaging a join requester for 5 minutes, while the request is pending. */
export const WINDOW_MS = 5 * 60_000;
const MAX_SEND_ATTEMPTS = 4;
const MAX_APPROVE_ATTEMPTS = 10;
const CONCURRENCY = 10;

interface Job {
  id: number;
  chat_id: number;
  telegram_id: number;
  user_chat_id: number;
  requested_at: Date;
  welcome_status: string;
  photo_sent: boolean;
  attempts: number;
}

interface JobGroup {
  title: string;
  auto_send: boolean;
  auto_approve: boolean;
  is_approved: boolean;
  template_id: number | null;
}

/**
 * Processes join requests stored in the join_jobs table for one bot: send the welcome message first, then approve.
 * Because jobs live in the database, a restart continues where it stopped.
 */
export function createWorker(db: Db, botId: number, bot: BotContext) {
  const running = new Map<number, Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let picking: Promise<void> | null = null;
  let stopped = false;

  async function pick() {
    if (stopped || !bot.api || !bot.info || running.size >= CONCURRENCY) return;
    const jobs = await db.query<{ id: number }>(
      `SELECT id FROM join_jobs WHERE bot_id = $1 AND state = 'queued' AND next_run_at <= $2 ORDER BY requested_at LIMIT $3`,
      [botId, new Date(), CONCURRENCY * 2],
    );
    for (const { id } of jobs) {
      if (running.size >= CONCURRENCY) break;
      if (running.has(id)) continue;
      const task = runJob(id)
        .catch(async (err) => {
          console.error(`Join job ${id} crashed:`, describeError(err));
          await db.query('UPDATE join_jobs SET next_run_at = $2 WHERE id = $1', [id, new Date(Date.now() + 10_000)]);
        })
        .finally(() => {
          running.delete(id);
          void kick();
        });
      running.set(id, task);
    }
  }

  function kick(): Promise<void> {
    picking ??= pick()
      .catch((err) => console.error('Join queue error:', describeError(err)))
      .finally(() => {
        picking = null;
      });
    return picking;
  }

  const reschedule = async (id: number, seconds: number, attempts: number) => {
    await db.query('UPDATE join_jobs SET next_run_at = $2, attempts = $3 WHERE id = $1', [
      id,
      new Date(Date.now() + seconds * 1000),
      attempts,
    ]);
  };

  const finish = async (id: number, approval: string) => {
    await db.query(`UPDATE join_jobs SET state = 'done', approval_status = $2 WHERE id = $1`, [id, approval]);
  };

  async function runJob(id: number) {
    // Re-read: the row may have changed since it was selected.
    const job = await db.one<Job>(`SELECT * FROM join_jobs WHERE id = $1 AND state = 'queued'`, [id]);
    if (!job) return;
    const group = await db.one<JobGroup>(
      'SELECT title, auto_send, auto_approve, is_approved, template_id FROM groups WHERE chat_id = $1 AND deleted_at IS NULL',
      [job.chat_id],
    );
    if (!group) return;
    // Never send welcomes or approve joins for a group until a Super Admin approves it.
    if (!group.is_approved) {
      await addLog(db, {
        botId,
        telegramId: job.telegram_id,
        chatId: job.chat_id,
        kind: 'welcome',
        status: 'skipped',
        detail: 'Group is awaiting Super Admin approval',
      });
      await db.query(`UPDATE join_jobs SET welcome_status = 'skipped' WHERE id = $1`, [job.id]);
      return finish(job.id, 'waiting_approval');
    }

    if (job.welcome_status === 'pending') {
      if (!(await sendWelcome(job, group))) return;
      job.attempts = 0;
    }

    if (!group.auto_approve) return finish(job.id, 'waiting_manual');

    try {
      await bot.api!.approveChatJoinRequest(job.chat_id, job.telegram_id);
    } catch (err) {
      if (err instanceof GrammyError && /USER_ALREADY_PARTICIPANT|HIDE_REQUESTER_MISSING/.test(err.description)) {
        return finish(job.id, 'external');
      }
      const delay = retryDelay(err);
      if (delay !== null && job.attempts + 1 < MAX_APPROVE_ATTEMPTS) {
        return reschedule(job.id, delay * (job.attempts + 1), job.attempts + 1);
      }
      console.error(`Could not approve ${job.telegram_id} in ${job.chat_id}:`, describeError(err));
      return finish(job.id, 'failed');
    }
    await markJoined(db, job.chat_id, job.telegram_id);
    return finish(job.id, 'approved');
  }

  /** Returns false when the send was rescheduled. */
  async function sendWelcome(job: Job, group: JobGroup) {
    const template = group.template_id
      ? await db.one<TemplateRow>('SELECT * FROM templates WHERE id = $1 AND deleted_at IS NULL', [group.template_id])
      : undefined;
    const log = async (status: 'sent' | 'failed' | 'skipped', detail?: string) => {
      await addLog(db, { botId, telegramId: job.telegram_id, chatId: job.chat_id, template, kind: 'welcome', status, detail });
      await db.query('UPDATE join_jobs SET welcome_status = $2, attempts = 0 WHERE id = $1', [job.id, status]);
      return true;
    };

    if (!group.auto_send) return log('skipped', 'Auto-send is turned off for this group');
    if (!template) return log('skipped', 'No template is assigned to this group');
    if (!template.is_active) return log('skipped', 'The assigned template is turned off');
    const deadline = job.requested_at.getTime() + WINDOW_MS;
    if (Date.now() >= deadline) return log('failed', 'The 5-minute messaging window had already expired');

    const member = await db.one('SELECT first_name, last_name, username FROM members WHERE telegram_id = $1', [
      job.telegram_id,
    ]);
    try {
      await sendTemplate(
        db,
        { botId, api: bot.api!, info: bot.info! },
        job.user_chat_id,
        template,
        buildVars(member ?? {}, group.title),
        'welcome',
        {
          photoSent: job.photo_sent,
          onPhotoSent: () => db.query('UPDATE join_jobs SET photo_sent = true WHERE id = $1', [job.id]),
        },
      );
    } catch (err) {
      const delay = retryDelay(err);
      if (delay !== null && job.attempts + 1 < MAX_SEND_ATTEMPTS && Date.now() + delay * 1000 < deadline) {
        await reschedule(job.id, delay, job.attempts + 1);
        return false;
      }
      return log('failed', describeError(err));
    }
    return log('sent');
  }

  return {
    kick,
    start() {
      stopped = false;
      timer = setInterval(() => void kick(), 1000);
      void kick();
    },
    /** Waits for all work that is due now. Used by tests. */
    async drain() {
      do {
        await kick();
        await Promise.all(running.values());
      } while (running.size);
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await picking;
      await Promise.all(running.values());
    },
  };
}

export type Worker = ReturnType<typeof createWorker>;
