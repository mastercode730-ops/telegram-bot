import { buildApp } from './app.js';
import { ensureAdmin } from './auth.js';
import { createBotManager } from './botManager.js';
import { createBroadcaster } from './broadcaster.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createTelegramUserManager } from './telegramUserClient.js';

const config = loadConfig();
const db = await openDb({ url: config.DATABASE_URL, dataDir: config.DATA_DIR });
await ensureAdmin(db, config.ADMIN_USERNAME, config.ADMIN_PASSWORD);

const bots = createBotManager(db, config);
await bots.ensureDefaultBot();
const broadcaster = createBroadcaster(db, bots);
const tgUsers = createTelegramUserManager(db, config);

const app = await buildApp({ config, db, bots, broadcaster, tgUsers });
await app.listen({ port: config.PORT, host: config.HOST });
console.log(`API listening on http://localhost:${config.PORT}`);

await bots.startAll();
broadcaster.start();
tgUsers.start();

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
  await broadcaster.stop();
  await tgUsers.stop();
  await bots.stopAll();
  await app.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
