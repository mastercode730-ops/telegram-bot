import { buildApp } from './app.js';
import { ensureAdmin } from './auth.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createBotContext, startBot } from './runtime.js';
import { createScheduler } from './scheduler.js';
import { createUpdateHandler } from './updates.js';
import { createWorker } from './worker.js';

const config = loadConfig();
const db = await openDb({ url: config.DATABASE_URL, dataDir: config.DATA_DIR });
await ensureAdmin(db, config.ADMIN_USERNAME, config.ADMIN_PASSWORD);

const bot = createBotContext(config);
const worker = createWorker(db, bot);
const scheduler = createScheduler(db, bot);
const handle = createUpdateHandler(db, bot, worker, config.PRIVACY_TEXT);
const app = await buildApp({ config, db, bot }, handle);

await app.listen({ port: config.PORT, host: config.HOST });
console.log(`API listening on http://localhost:${config.PORT}`);

const stopBot = startBot(config, bot, handle, () => {
  void worker.kick();
  void scheduler.kick();
});
worker.start();
void scheduler.start();

// Old update IDs are only needed to detect redelivery.
const prune = () =>
  db
    .query(`DELETE FROM telegram_updates WHERE processed_at < now() - interval '7 days'`)
    .catch((err) => console.error('Cleanup failed:', err.message));
void prune();
const pruneTimer = setInterval(prune, 6 * 60 * 60_000);

let closing = false;
async function shutdown() {
  if (closing) return process.exit(1);
  closing = true;
  clearInterval(pruneTimer);
  await stopBot();
  await scheduler.stop();
  await worker.stop();
  await app.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
