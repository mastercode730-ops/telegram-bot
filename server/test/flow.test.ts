import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Update } from 'grammy/types';
import { buildApp } from '../src/app.js';
import { ensureAdmin } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { buildVars, render } from '../src/format.js';
import { csvCell } from '../src/routes/members.js';
import { createApi, type BotContext } from '../src/telegram.js';
import { createUpdateHandler } from '../src/updates.js';
import { createWorker, type Worker } from '../src/worker.js';

// A fake Telegram: records every call, and can be told to fail.
const calls: { method: string; payload: any }[] = [];
const failures: Record<string, { error_code: number; description: string; parameters?: object }[]> = {};
const api = createApi('1:test');
api.config.use(async (_prev, method, payload) => {
  calls.push({ method, payload });
  const failure = failures[method]?.shift();
  if (failure) return { ok: false, ...failure } as any;
  const results: Record<string, unknown> = {
    sendPhoto: { message_id: 1, photo: [{ file_id: 'FILE123' }] },
    sendMessage: { message_id: 2 },
    getChat: { id: -100500, type: 'supergroup', title: 'Added by ID' },
    getChatMember: { status: 'administrator', can_invite_users: true },
    createChatInviteLink: { invite_link: 'https://t.me/+abc' },
  };
  return { ok: true, result: results[method] ?? true } as any;
});

const bot: BotContext = { api, info: { id: 1, username: 'test_bot', name: 'Test' }, error: null };
const config = loadConfig({ BOT_MODE: 'webhook', BOT_TOKEN: '1:test', PUBLIC_URL: 'https://example.com', WEBHOOK_SECRET: 'a'.repeat(32) });
let db: Db;
let worker: Worker;
let app: Awaited<ReturnType<typeof buildApp>>;
let handle: (u: Update) => Promise<void>;
let cookie = '';

const GROUP = { id: -100123, type: 'supergroup' as const, title: 'Test <Group>' };
const now = () => Math.floor(Date.now() / 1000);
let updateId = 1000;

const joinRequest = (userId: number, date = now()): Update =>
  ({
    update_id: ++updateId,
    chat_join_request: {
      chat: GROUP,
      from: { id: userId, is_bot: false, first_name: 'Asha & Co', username: `user${userId}` },
      user_chat_id: userId,
      date,
      bio: 'Hello',
    },
  }) as Update;

const startMessage = (userId: number, text: string): Update =>
  ({
    update_id: ++updateId,
    message: {
      message_id: 1,
      date: now(),
      chat: { id: userId, type: 'private', first_name: 'Asha' },
      from: { id: userId, is_bot: false, first_name: 'Asha' },
      text,
    },
  }) as Update;

async function request(method: string, url: string, body?: unknown) {
  const res = await app.inject({
    method: method as 'GET',
    url: `/api${url}`,
    headers: { cookie, 'x-requested-with': 'admin' },
    payload: body as object | undefined,
  });
  return { status: res.statusCode, body: res.headers['content-type']?.toString().includes('json') ? res.json() : res.body, res };
}

async function run(update: Update) {
  calls.length = 0;
  await handle(update);
  await worker.drain();
  return calls.map((c) => c.method);
}

let templateId: number;

before(async () => {
  db = await openDb();
  await ensureAdmin(db, 'admin', 'password123');
  worker = createWorker(db, bot);
  handle = createUpdateHandler(db, bot, worker, 'Privacy text');
  app = await buildApp({ config, db, bot }, handle);
});

after(async () => {
  await worker.stop();
  await app.close();
  await db.close();
});

test('formatting escapes text and keeps only supported tags', () => {
  const out = render('<b>Hi {first_name}</b> 2<3 <script>x</script> {unknown}', buildVars({ first_name: '<i>' }, 'G'));
  assert.equal(out.html, '<b>Hi &lt;i&gt;</b> 2&lt;3 &lt;script&gt;x&lt;/script&gt; {unknown}');
  assert.equal(out.error, null);
  assert.match(render('<b>open', buildVars({}, '')).error!, /not closed/);
});

test('CSV cells cannot start a spreadsheet formula', () => {
  assert.equal(csvCell('=1+1'), `"'=1+1"`);
  assert.equal(csvCell(-100123), '"-100123"');
});

test('API needs a login and the anti-CSRF header', async () => {
  assert.equal((await request('GET', '/members')).status, 401);
  const blocked = await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} });
  assert.equal(blocked.statusCode, 403);
  assert.equal((await request('POST', '/auth/login', { username: 'admin', password: 'nope' })).status, 401);
  const ok = await request('POST', '/auth/login', { username: 'admin', password: 'password123' });
  assert.equal(ok.status, 200);
  cookie = String(ok.res.headers['set-cookie']).split(';')[0];
  assert.equal((await request('GET', '/auth/me')).body.username, 'admin');
});

test('templates are validated and saved', async () => {
  const input = {
    name: 'Welcome',
    body: 'Hi <b>{first_name}</b>, welcome to {group_name}!',
    imageId: null,
    buttons: [{ text: 'Website', url: 'https://example.com' }],
    startButtonEnabled: true,
    startButtonText: 'Get guide',
    startReply: 'Here is your guide, {first_name}',
    isActive: true,
  };
  assert.equal((await request('POST', '/templates', { ...input, body: '<b>oops' })).status, 400);
  assert.equal((await request('POST', '/templates', { ...input, buttons: [{ text: 'x', url: 'javascript:1' }] })).status, 400);
  const saved = await request('POST', '/templates', input);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.buttons, input.buttons);
  templateId = saved.body.id;
});

test('image upload is checked and attached to the template', async () => {
  const upload = async (bytes: Buffer) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), 'a.png');
    const encoded = new Response(form);
    return app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { cookie, 'x-requested-with': 'admin', 'content-type': encoded.headers.get('content-type')! },
      payload: Buffer.from(await encoded.arrayBuffer()),
    });
  };
  assert.equal((await upload(Buffer.from('not an image'))).statusCode, 400);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const res = await upload(png);
  assert.equal(res.statusCode, 200, res.body);
  const served = await app.inject({ url: `/api/images/${res.json().id}`, headers: { cookie } });
  assert.deepEqual(served.rawPayload, png);
  const t = (await request('GET', `/templates/${templateId}`)).body;
  const updated = await request('PUT', `/templates/${templateId}`, {
    name: t.name, body: t.body, imageId: res.json().id, buttons: t.buttons, startButtonEnabled: true,
    startButtonText: t.start_button_text, startReply: t.start_reply, isActive: true,
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
});

test('join request: sends the welcome BEFORE approving, and saves the member', async () => {
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: GROUP, from: { id: 9, is_bot: false, first_name: 'Owner' }, date: now(),
      old_chat_member: { status: 'left' }, new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  const patched = await request('PATCH', `/groups/${GROUP.id}`, { templateId, autoApprove: true });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.can_invite_users, true);

  const update = joinRequest(111);
  assert.deepEqual(await run(update), ['sendPhoto', 'approveChatJoinRequest']);
  assert.equal(calls[0].payload.caption, 'Hi <b>Asha &amp; Co</b>, welcome to Test &lt;Group&gt;!');
  assert.equal(calls[0].payload.reply_markup.inline_keyboard[0][0].url, `https://t.me/test_bot?start=w_${templateId}`);

  const member = (await request('GET', '/members/111')).body;
  assert.equal(member.bio, 'Hello');
  assert.equal(member.reachability, 'not_started');
  assert.equal(member.memberships[0].status, 'joined');
  assert.equal(member.logs[0].status, 'sent');

  assert.deepEqual(await run(update), [], 'a redelivered update must not send twice');
});

test('the uploaded image is reused by file_id', async () => {
  await run(joinRequest(112));
  assert.equal(calls[0].payload.photo, 'FILE123');
});

test('pressing Start makes a member reachable and delivers the follow-up', async () => {
  assert.deepEqual(await run(startMessage(111, `/start w_${templateId}`)), ['sendMessage']);
  assert.match(calls[0].payload.text, /Here is your guide/);
  assert.equal((await request('GET', '/members/111')).body.reachability, 'reachable');
});

test('someone who never got that welcome cannot request its follow-up', async () => {
  await run(startMessage(999, `/start w_${templateId}`));
  assert.doesNotMatch(calls[0].payload.text, /guide/);
});

test('a blocked message is logged and the person is still approved', async () => {
  failures.sendPhoto = [{ error_code: 403, description: 'Forbidden: bot can\'t initiate conversation' }];
  assert.deepEqual(await run(joinRequest(113)), ['sendPhoto', 'approveChatJoinRequest']);
  const logs = (await request('GET', '/logs?status=failed')).body;
  assert.equal(logs.total, 1);
});

test('a rate limit is retried later, and approval waits for it', async () => {
  failures.sendPhoto = [{ error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 1 } }];
  assert.deepEqual(await run(joinRequest(114)), ['sendPhoto']);
  await db.query(`UPDATE join_jobs SET next_run_at = $1 WHERE state = 'queued'`, [new Date(0)]);
  calls.length = 0;
  await worker.drain();
  assert.deepEqual(calls.map((c) => c.method), ['sendPhoto', 'approveChatJoinRequest']);
});

test('an expired request is not messaged', async () => {
  assert.deepEqual(await run(joinRequest(115, now() - 600)), ['approveChatJoinRequest']);
});

test('manual approval mode sends the welcome and waits for the admin', async () => {
  await request('PATCH', `/groups/${GROUP.id}`, { autoApprove: false });
  assert.deepEqual(await run(joinRequest(116)), ['sendPhoto']);
  const list = (await request('GET', '/members?status=pending')).body;
  assert.equal(list.total, 1);
  calls.length = 0;
  const res = await request('POST', `/memberships/${list.items[0].memberships[0].id}/approve`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(calls.map((c) => c.method), ['approveChatJoinRequest']);
});

test('leaving and blocking are tracked', async () => {
  const user = { id: 111, is_bot: false, first_name: 'Asha' };
  await run({
    update_id: ++updateId,
    chat_member: { chat: GROUP, from: user, date: now(), old_chat_member: { status: 'member', user }, new_chat_member: { status: 'left', user } },
  } as unknown as Update);
  await run({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: 111, type: 'private', first_name: 'Asha' }, from: user, date: now(),
      old_chat_member: { status: 'member' }, new_chat_member: { status: 'kicked' },
    },
  } as unknown as Update);
  const member = (await request('GET', '/members/111')).body;
  assert.equal(member.memberships[0].status, 'left');
  assert.equal(member.reachability, 'blocked');
});

test('dashboard, search, filters, export, group tools and deletion work', async () => {
  const dash = await request('GET', '/dashboard?tz=Asia/Kolkata');
  assert.equal(dash.status, 200, JSON.stringify(dash.body));
  assert.equal(dash.body.series.length, 14);
  assert.equal(dash.body.totals.requests, 6);
  assert.equal((await request('GET', '/members?search=%40user112')).body.total, 1);
  assert.equal((await request('GET', `/members?groupId=${GROUP.id}&status=left`)).body.total, 1);
  const csv = await request('GET', '/members/export.csv');
  assert.match(String(csv.body), /telegram_id,first_name/);
  const added = await request('POST', '/groups', { chat: '-100500' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal((await request('POST', `/groups/-100500/invite-link`)).body.invite_link, 'https://t.me/+abc');
  assert.equal((await request('POST', `/templates/${templateId}/test`, { telegramId: 999 })).status, 200);
  assert.equal((await request('DELETE', '/members/111')).status, 200);
  assert.equal((await request('GET', '/members/111')).status, 404);
  assert.equal((await request('DELETE', `/templates/${templateId}`)).status, 200);
});

test('webhook rejects a wrong secret and accepts the right one', async () => {
  const send = (secret: string) =>
    app.inject({ method: 'POST', url: '/telegram/webhook', headers: { 'x-telegram-bot-api-secret-token': secret }, payload: { update_id: ++updateId } });
  assert.equal((await send('wrong')).statusCode, 401);
  assert.equal((await send('a'.repeat(32))).statusCode, 200);
});
