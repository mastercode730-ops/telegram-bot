// Creates .env with a random admin password and webhook secret. Never overwrites an existing file.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const target = new URL('../.env', import.meta.url);
if (existsSync(target)) {
  console.log('.env already exists; nothing changed.');
} else {
  const content = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
    .replace(/^ADMIN_PASSWORD=.*$/m, `ADMIN_PASSWORD=${randomBytes(12).toString('base64url')}`)
    .replace(/^WEBHOOK_SECRET=.*$/m, `WEBHOOK_SECRET=${randomBytes(32).toString('hex')}`);
  writeFileSync(target, content, { flag: 'wx' });
  console.log('Created .env');
  console.log('Your admin password is in the ADMIN_PASSWORD line of .env.');
  console.log('Next: add BOT_TOKEN to .env, then run: npm run dev');
}
