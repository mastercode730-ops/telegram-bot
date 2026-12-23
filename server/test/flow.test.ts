import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { Update } from 'grammy/types';
import { buildApp } from '../src/app.js';
import { createSession, ensureAdmin, hashPassword } from '../src/auth.js';
import { createBotManager, type BotManager } from '../src/botManager.js';
import { createBroadcaster } from '../src/broadcaster.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { buildVars, render } from '../src/format.js';
import { csvCell } from '../src/routes/members.js';
import { type Scheduler } from '../src/scheduler.js';
import { SCHEMA } from '../src/schema.js';
import { createApi, type BotContext } from '../src/telegram.js';
import { resolveVoiceVariant, VOICE_EFFECTS } from '../src/voiceChanger.js';
import { type Worker } from '../src/worker.js';

// A fake Telegram: records every call, and can be told to fail.
const calls: { method: string; payload: any }[] = [];
const failures: Record<string, { error_code: number; description: string; parameters?: object }[]> = {};
const api = createApi('1:test');
let sentId = 5000;
let topicSeq = 7000;
api.config.use(async (_prev, method, payload) => {
  calls.push({ method, payload });
  const failure = failures[method]?.shift();
  if (failure) return { ok: false, ...failure } as any;
  const results: Record<string, unknown> = {
    sendPhoto: {
      message_id: ++sentId,
      photo: [{ file_id: 'FILE123', file_size: 1024 }],
      ...(payload?.caption && !payload?.parse_mode ? { caption: payload.caption } : {}),
      ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}),
    },
    sendVoice: {
      message_id: ++sentId,
      voice: { file_id: 'VOICE_FILE_123', duration: payload?.duration ?? 5, mime_type: 'audio/ogg', file_size: 2048 },
      ...(payload?.caption && !payload?.parse_mode ? { caption: payload.caption } : {}),
      ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}),
    },
    sendVideo: {
      message_id: ++sentId,
      video: { file_id: 'VIDEO_FILE_123', duration: 4, mime_type: 'video/mp4', file_name: 'clip.mp4', file_size: 4096 },
      ...(payload?.caption && !payload?.parse_mode ? { caption: payload.caption } : {}),
      ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}),
    },
    sendAudio: {
      message_id: ++sentId,
      audio: { file_id: 'AUDIO_FILE_123', duration: payload?.duration ?? 6, mime_type: 'audio/mpeg', file_name: 'track.mp3', file_size: 3072 },
      ...(payload?.caption && !payload?.parse_mode ? { caption: payload.caption } : {}),
      ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}),
    },
    sendDocument: {
      message_id: ++sentId,
      document: { file_id: 'DOC_FILE_123', mime_type: 'application/pdf', file_name: 'guide.pdf', file_size: 5120 },
      ...(payload?.caption && !payload?.parse_mode ? { caption: payload.caption } : {}),
      ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}),
    },
    sendMessage: { message_id: ++sentId, ...(payload?.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}) },
    createForumTopic: { message_thread_id: ++topicSeq, name: payload?.name ?? 'Topic', icon_color: 0x6fb9f0 },
    getFile: { file_id: 'x', file_path: 'documents/file_7.html' },
    getChat: { id: typeof payload?.chat_id === 'number' ? payload.chat_id : -100500, type: 'supergroup', title: `Group ${payload?.chat_id ?? -100500}` },
    getChatMember: { status: 'administrator', can_invite_users: true },
    createChatInviteLink: { invite_link: 'https://t.me/+abc' },
  };
  return { ok: true, result: results[method] ?? true } as any;
});

const downloads: string[] = [];
const bot: BotContext = {
  botId: 1,
  api,
  info: { id: 1, username: 'test_bot', name: 'Test' },
  error: null,
  download: async (path) => (downloads.push(path), new Response('0123456789')),
};
const config = loadConfig({ BOT_MODE: 'webhook', BOT_TOKEN: '1:test', PUBLIC_URL: 'https://example.com', WEBHOOK_SECRET: 'a'.repeat(32) });
let db: Db;
let bots: BotManager;
let worker: Worker;
let scheduler: Scheduler;
let app: Awaited<ReturnType<typeof buildApp>>;
let handle: (u: Update) => Promise<void>;
let cookie = '';
let staff2Cookie = '';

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

let incomingId = 100;

const startMessage = (userId: number, text: string): Update =>
  ({
    update_id: ++updateId,
    message: {
      message_id: ++incomingId,
      date: now(),
      chat: { id: userId, type: 'private', first_name: 'Asha' },
      from: { id: userId, is_bot: false, first_name: 'Asha' },
      text,
    },
  }) as Update;

async function request(method: string, url: string, body?: unknown, customCookie = cookie) {
  const res = await app.inject({
    method: method as 'GET',
    url: `/api${url}`,
    headers: { cookie: customCookie, 'x-requested-with': 'admin' },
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
  bots = createBotManager(db, config);
  await bots.ensureDefaultBot();
  const registered = bots.registerFake(1, bot, { mode: 'webhook', webhookSecret: 'a'.repeat(32) });
  await db.query(`UPDATE bots SET tg_bot_id = 1, username = 'test_bot', first_name = 'Test' WHERE id = 1`);
  worker = registered.worker;
  scheduler = registered.scheduler;
  handle = registered.handle;
  app = await buildApp({
    config,
    db,
    bots,
    verifyBotToken: async (token) => {
      const id = Number(token.split(':')[0]) || 2;
      return { id, username: `bot_${id}`, name: `Bot ${id}` };
    },
  });
});

after(async () => {
  await bots.stopAll();
  await app.close();
  await db.close();
});

test('formatting escapes text and keeps all supported rich-text tags', () => {
  const out = render(
    '<b>Hi {first_name}</b> <i>it</i> <u>un</u> <s>st</s> <tg-spoiler>sec</tg-spoiler> <blockquote>q</blockquote> <code>c</code> <pre>p</pre> <a href="https://example.com">link</a> 2<3 <script>x</script> {unknown}',
    buildVars({ first_name: '<i>' }, 'G'),
  );
  assert.equal(
    out.html,
    '<b>Hi &lt;i&gt;</b> <i>it</i> <u>un</u> <s>st</s> <tg-spoiler>sec</tg-spoiler> <blockquote>q</blockquote> <code>c</code> <pre>p</pre> <a href="https://example.com">link</a> 2&lt;3 &lt;script&gt;x&lt;/script&gt; {unknown}',
  );
  assert.equal(out.error, null);
  assert.match(render('<b>open', buildVars({}, '')).error!, /not closed/);
  assert.match(render('<tg-spoiler>open', buildVars({}, '')).error!, /not closed/);
  assert.match(render('<blockquote>open', buildVars({}, '')).error!, /not closed/);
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

test('join request: unapproved Telegram group is quarantined until Super Admin approves, then sends welcome BEFORE approving', async () => {
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: GROUP, from: { id: 9, is_bot: false, first_name: 'Owner' }, date: now(),
      old_chat_member: { status: 'left' }, new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);

  // Before Super Admin approves the group, the bot must NOT send welcomes or auto-approve joins.
  const preGroup = (await request('GET', '/groups')).body.find((g: any) => g.chat_id === GROUP.id);
  assert.equal(preGroup.is_approved, false);
  await request('PATCH', `/groups/${GROUP.id}`, { templateId, autoApprove: true });
  assert.deepEqual(await run(joinRequest(110)), [], 'unapproved group must not send welcome or approve');

  // Super Admin approves the group; now welcome + auto-approve works normally.
  const approved = await request('POST', `/groups/${GROUP.id}/approve`);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.is_approved, true);
  assert.equal(approved.body.can_invite_users, true);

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
  const req116 = list.items.find((m: any) => m.telegram_id === 116).memberships.find((x: any) => x.status === 'pending');
  assert.ok(req116);
  calls.length = 0;
  const res = await request('POST', `/memberships/${req116.id}/approve`);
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
  assert.equal(dash.body.totals.requests, 7);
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

const incoming = (userId: number, content: object, kind: 'message' | 'edited_message' = 'message', messageId = ++incomingId) =>
  ({
    update_id: ++updateId,
    [kind]: {
      message_id: messageId,
      date: now(),
      edit_date: now(),
      chat: { id: userId, type: 'private', first_name: 'Chat' },
      from: { id: userId, is_bot: false, first_name: 'Chat' },
      ...content,
    },
  }) as unknown as Update;

const thread = async (id: number) => (await request('GET', `/chats/${id}`)).body;

test('the inbox keeps both sides of a conversation in order', async () => {
  await run(incoming(500, { text: '/start' }));
  await run(incoming(500, { text: 'Hello, I need help', entities: [{ type: 'bold', offset: 0, length: 5 }] }));
  const { messages } = await thread(500);
  assert.deepEqual(
    messages.map((m: any) => [m.direction, m.source]),
    [['in', 'user'], ['out', 'auto'], ['in', 'user']],
  );
  assert.match(messages[1].text, /You're all set/);
  assert.equal(messages[2].entities[0].type, 'bold');
});

test('welcome messages appear in the chat with their buttons and image', async () => {
  const { messages } = await thread(112);
  const welcome = messages.find((m: any) => m.source === 'welcome');
  assert.equal(welcome.kind, 'photo');
  assert.equal(welcome.has_file, true);
  assert.equal(welcome.text, 'Hi Asha & Co, welcome to Test <Group>!');
  assert.equal(welcome.buttons[0].text, 'Get guide');
  assert.equal('file_id' in welcome, false);
});

test('unread counts, filters, search and marking as read work', async () => {
  const before = (await request('GET', '/chats/unread')).body;
  const list = (await request('GET', '/chats?filter=unread&search=need%20help')).body;
  assert.equal(list.total, 1);
  assert.equal(Number(list.items[0].unread), 2);
  const { messages } = await thread(500);
  await request('POST', '/chats/500/read', { upTo: messages.at(-1).id });
  assert.equal((await request('GET', '/chats/unread')).body.messages, before.messages - 2);
  assert.equal((await request('GET', '/chats?filter=unread&search=need%20help')).body.total, 0);
  assert.equal((await request('GET', '/chats?filter=wrote&search=need%20help')).body.total, 1);
});

test('edits keep the original text', async () => {
  await run(incoming(500, { text: 'first version' }, 'message', 900));
  await run(incoming(500, { text: 'second version' }, 'edited_message', 900));
  await run(incoming(500, { text: 'third version' }, 'edited_message', 900));
  const edited = (await thread(500)).messages.at(-1);
  assert.equal(edited.text, 'third version');
  assert.equal(edited.original_text, 'first version');
  assert.ok(edited.edited_at);
});

test('an admin reply is sent as plain text and saved', async () => {
  calls.length = 0;
  const res = await request('POST', '/chats/500/messages', { text: '  2 < 3 <b>not bold</b> {first_name}  ' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(calls[0].payload.text, '2 < 3 <b>not bold</b> {first_name}');
  assert.equal(calls[0].payload.parse_mode, undefined);
  const last = (await thread(500)).messages.at(-1);
  assert.deepEqual([last.source, last.admin_name], ['reply', 'admin']);
  assert.equal((await request('POST', '/chats/500/messages', { text: '   ' })).status, 400);
});

test('replies are refused for people who have not started the bot, or who blocked it', async () => {
  calls.length = 0;
  assert.equal((await request('POST', '/chats/112/messages', { text: 'hi' })).status, 409);
  assert.equal(calls.length, 0);
  failures.sendMessage = [{ error_code: 403, description: 'Forbidden: bot was blocked by the user' }];
  const count = (await thread(500)).total;
  assert.equal((await request('POST', '/chats/500/messages', { text: 'hi' })).status, 409);
  assert.equal((await thread(500)).member.reachability, 'blocked');
  assert.equal((await thread(500)).total, count, 'a failed reply is not shown as sent');
});

test('files from users are never rendered as web pages, and support byte ranges', async () => {
  await run(incoming(500, { document: { file_id: 'DOC', file_name: 'evil.html', mime_type: 'text/html', file_size: 10 }, caption: 'open me' }));
  await run(incoming(500, { voice: { file_id: 'VOICE', duration: 3, mime_type: 'audio/ogg' } }));
  await run(incoming(500, { video: { file_id: 'BIG', mime_type: 'video/mp4', file_size: 30 * 1024 * 1024, duration: 9 } }));
  const [doc, voice, big] = (await thread(500)).messages.slice(-3);
  assert.equal(doc.inline_type, null);
  const download = await request('GET', `/chats/files/${doc.id}`);
  assert.equal(download.res.headers['content-type'], 'application/octet-stream');
  assert.match(String(download.res.headers['content-disposition']), /^attachment;.*evil\.html/);
  assert.match(String(download.res.headers['content-security-policy']), /sandbox/);
  const part = await app.inject({ url: `/api/chats/files/${voice.id}`, headers: { cookie, range: 'bytes=2-4' } });
  assert.equal(part.statusCode, 206);
  assert.equal(part.body, '234');
  assert.equal(part.headers['content-type'], 'audio/ogg');
  assert.equal(big.too_large, true);
  assert.equal((await request('GET', `/chats/files/${big.id}`)).status, 413);
  assert.equal((await app.inject({ url: `/api/chats/files/${voice.id}` })).statusCode, 401);
});

test('contacts, locations and unknown message types are kept', async () => {
  await run(incoming(500, { location: { latitude: 12.5, longitude: 77.5 } }));
  await run(incoming(500, { story: { id: 1 } }));
  const [place, other] = (await thread(500)).messages.slice(-2);
  assert.equal(place.kind, 'location');
  assert.equal(place.meta.location.latitude, 12.5);
  assert.equal(other.kind, 'other');
});

test('deleting a member removes them from the portal while keeping all DB records safe', async () => {
  await request('DELETE', '/members/500');
  assert.equal((await request('GET', '/members/500')).status, 404);
  assert.equal((await request('GET', '/chats/500')).status, 404);
  const activeMsgs = await db.one<{ n: number }>(
    'SELECT count(*)::int AS n FROM chat_messages WHERE telegram_id = 500 AND deleted_at IS NULL',
  );
  assert.equal(activeMsgs!.n, 0);
  const dbMember = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM members WHERE telegram_id = 500');
  assert.ok(dbMember?.deleted_at, 'member row must stay preserved in DB with deleted_at');
  const totalMsgs = await db.one<{ n: number }>('SELECT count(*)::int AS n FROM chat_messages WHERE telegram_id = 500');
  assert.ok(totalMsgs!.n > 0, 'chat_messages rows must stay preserved in DB');
});

test('schema migration promotes existing pre-RBAC admin accounts to super_admin with soft-delete columns', async () => {
  const lite = await PGlite.create();
  try {
    await lite.exec(`
      CREATE TABLE admins (
        id serial PRIMARY KEY,
        username text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    const hash = await hashPassword('existing-pass-123');
    await lite.query('INSERT INTO admins (username, password_hash) VALUES ($1, $2)', ['admin', hash]);

    await lite.exec(SCHEMA);
    await lite.exec(SCHEMA); // idempotent on restart

    const res = await lite.query<{ username: string; password_hash: string; role: string; max_groups: number; deleted_at: Date | null }>(
      'SELECT username, password_hash, role, max_groups, deleted_at FROM admins WHERE username = $1',
      ['admin'],
    );
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].role, 'super_admin');
    assert.equal(res.rows[0].max_groups, 1);
    assert.equal(res.rows[0].deleted_at, null);
    assert.equal(res.rows[0].password_hash, hash);
  } finally {
    await lite.close();
  }
});

test('RBAC: Super Admin creates scoped Admins with default max_groups=1 and manages assignments', async () => {
  const me = await request('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.role, 'super_admin');
  assert.ok(me.body.permissions.includes('users:manage'));

  const superStatus = await request('GET', '/status');
  assert.equal(superStatus.status, 200);
  assert.equal(superStatus.body.mode, 'webhook');
  assert.ok(superStatus.body.database);
  assert.ok(superStatus.body.privacyText);

  const list = await request('GET', '/users');
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].username, 'admin');
  assert.equal(list.body[0].role, 'super_admin');
  assert.equal('password_hash' in list.body[0], false);

  const superId = list.body[0].id;
  assert.equal((await request('PATCH', `/users/${superId}`, { role: 'admin' })).status, 400);
  assert.equal((await request('DELETE', `/users/${superId}`)).status, 400);

  // Create a shared template as Super Admin to test template assignment.
  const sharedTpl = await request('POST', '/templates', {
    name: 'Shared Template',
    body: 'Shared hello {first_name}!',
    imageId: null,
    buttons: [],
    startButtonEnabled: false,
    startButtonText: '',
    startReply: '',
    isActive: true,
  });
  assert.equal(sharedTpl.status, 200);

  // Create staff1 assigned to GROUP (-100123) and sharedTpl, default max_groups = 1.
  const created = await request('POST', '/users', {
    username: 'staff1',
    password: 'staffpassword123',
    role: 'admin',
    groupIds: [GROUP.id],
    templateIds: [sharedTpl.body.id],
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.username, 'staff1');
  assert.equal(created.body.role, 'admin');
  assert.equal(created.body.max_groups, 1);
  assert.deepEqual(created.body.group_ids, [GROUP.id]);
  assert.deepEqual(created.body.template_ids, [sharedTpl.body.id]);

  // Cannot assign 2 groups when maxGroups is 1.
  assert.equal(
    (
      await request('POST', '/users', {
        username: 'overlimit',
        password: 'password123',
        role: 'admin',
        maxGroups: 1,
        groupIds: [GROUP.id, -100500],
      })
    ).status,
    400,
  );

  // Case-insensitive duplicate username is rejected.
  assert.equal(
    (await request('POST', '/users', { username: 'STAFF1', password: 'anotherpassword123', role: 'admin' })).status,
    409,
  );
});

test('RBAC: Admin sees only assigned groups/templates, personal details stay hidden unless enabled, and all bot/group controls remain Super Admin only', async () => {
  const login = await request('POST', '/auth/login', { username: 'staff1', password: 'staffpassword123' }, '');
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.role, 'admin');
  assert.equal(login.body.maxGroups, 1);
  assert.equal(login.body.canViewMemberDetails, false);
  assert.equal(login.body.canScheduleMessages, true);
  const adminCookie = String(login.res.headers['set-cookie']).split(';')[0];

  // Bot status & bot list are strictly Super Admin only (403 for Admin).
  const adminStatus = await request('GET', '/status', undefined, adminCookie);
  assert.equal(adminStatus.status, 403);
  const adminBots = await request('GET', '/bots', undefined, adminCookie);
  assert.equal(adminBots.status, 403);

  // 1. Group scoping & limits: staff1 (max_groups=1) already has GROUP (-100123), so adding another is blocked (403);
  //    staff1 CANNOT toggle autoApprove, approve/leave, or delete groups, nor refresh/link an unassigned group.
  const staffGroups = await request('GET', '/groups', undefined, adminCookie);
  assert.equal(staffGroups.status, 200);
  assert.deepEqual(staffGroups.body.map((g: any) => g.chat_id), [GROUP.id]);
  assert.equal(staffGroups.body[0].bot_name, null);
  assert.equal(staffGroups.body[0].bot_username, null);
  assert.equal((await request('POST', '/groups', { chat: '-100777' }, adminCookie)).status, 403);
  assert.equal((await request('PATCH', `/groups/${GROUP.id}`, { autoApprove: true }, adminCookie)).status, 403);
  assert.equal((await request('POST', `/groups/-100500/refresh`, undefined, adminCookie)).status, 403);
  assert.equal((await request('POST', `/groups/-100500/invite-link`, undefined, adminCookie)).status, 403);
  assert.equal((await request('POST', `/groups/${GROUP.id}/approve`, undefined, adminCookie)).status, 403);
  assert.equal((await request('POST', `/groups/${GROUP.id}/leave`, undefined, adminCookie)).status, 403);
  assert.equal((await request('DELETE', `/groups/${GROUP.id}`, undefined, adminCookie)).status, 403);

  // 2. Template scoping: staff1 sees shared template, can create/edit own template, CANNOT delete or see Super Admin private templates.
  const beforeTpls = await request('GET', '/templates', undefined, adminCookie);
  assert.equal(beforeTpls.status, 200);
  assert.equal(beforeTpls.body.length, 1);
  assert.equal(beforeTpls.body[0].name, 'Shared Template');

  const superOnlyTpl = await request('POST', '/templates', {
    name: 'Super Private Template',
    body: 'Secret {first_name}',
    imageId: null,
    buttons: [],
    startButtonEnabled: false,
    startButtonText: '',
    startReply: '',
    isActive: true,
  });
  assert.equal(superOnlyTpl.status, 200);
  assert.equal((await request('GET', `/templates/${superOnlyTpl.body.id}`, undefined, adminCookie)).status, 403);

  const tplInput = {
    name: 'Staff Template',
    body: 'Hello {first_name}!',
    imageId: null,
    buttons: [{ text: 'Docs', url: 'https://example.com' }],
    startButtonEnabled: false,
    startButtonText: '',
    startReply: '',
    isActive: true,
  };
  const createdTpl = await request('POST', '/templates', tplInput, adminCookie);
  assert.equal(createdTpl.status, 200, JSON.stringify(createdTpl.body));
  const staffTplId = createdTpl.body.id;

  const updatedTpl = await request('PUT', `/templates/${staffTplId}`, { ...tplInput, name: 'Staff Template v2' }, adminCookie);
  assert.equal(updatedTpl.status, 200);
  assert.equal(updatedTpl.body.name, 'Staff Template v2');
  assert.equal((await request('DELETE', `/templates/${staffTplId}`, undefined, adminCookie)).status, 403);

  // 3. Privacy mode (can_view_member_details = false by default):
  // User 600 chats with bot AND joins GROUP.
  await run(incoming(600, { text: '/start' }));
  await run(incoming(600, { text: 'Need assistance' }));
  await run(joinRequest(600));
  const m600 = (await request('GET', '/members/600')).body;
  const req600 = m600.memberships.find((x: any) => x.status === 'pending');
  assert.equal((await request('POST', `/memberships/${req600.id}/approve`, undefined, adminCookie)).status, 200);

  // Personal details endpoints are strictly blocked (403) while can_view_member_details = false.
  assert.equal((await request('GET', '/members/600', undefined, adminCookie)).status, 403);
  assert.equal((await request('GET', '/members/export.csv', undefined, adminCookie)).status, 403);
  // Real telegram_id 600 cannot be used directly in /chats/600 when details are hidden!
  assert.equal((await request('GET', '/chats/600', undefined, adminCookie)).status, 403);

  // Inbox list hides real telegram_id, username, and last_name — exposes only opaque ref_id & messages!
  const maskedChats = await request('GET', '/chats', undefined, adminCookie);
  assert.equal(maskedChats.status, 200);
  const chat600Item = maskedChats.body.items.find((c: any) => c.last_text === 'Need assistance');
  assert.ok(chat600Item);
  assert.notEqual(chat600Item.telegram_id, 600, 'real Telegram ID must NOT be exposed when details are hidden');
  assert.equal(chat600Item.username, null);
  assert.equal(chat600Item.last_name, null);

  // Admin CAN open the Inbox thread and reply using the opaque ref_id!
  const opaqueRef = chat600Item.telegram_id;
  const chatThread = await request('GET', `/chats/${opaqueRef}`, undefined, adminCookie);
  assert.equal(chatThread.status, 200);
  assert.equal(chatThread.body.member.telegram_id, opaqueRef);
  assert.equal(chatThread.body.member.username, null);
  assert.equal((await request('POST', `/chats/${opaqueRef}/read`, { upTo: chatThread.body.messages.at(-1).id }, adminCookie)).status, 200);
  const replyRes = await request('POST', `/chats/${opaqueRef}/messages`, { text: 'Happy to help!' }, adminCookie);
  assert.equal(replyRes.status, 200, JSON.stringify(replyRes.body));
  const afterReply = await request('GET', `/chats/${opaqueRef}`, undefined, adminCookie);
  assert.equal(afterReply.body.messages.at(-1).admin_name, 'staff1');

  // Masked /members list hides bio, username, real telegram_id, phone.
  const maskedMembers = await request('GET', '/members', undefined, adminCookie);
  assert.equal(maskedMembers.status, 200);
  assert.ok(maskedMembers.body.items.every((m: any) => m.bio === null && m.username === null && m.phone === null && m.telegram_id !== 600));

  // Super Admin enables canViewMemberDetails for staff1 -> now staff1 can view details & export CSV for GROUP!
  const staffRow = (await request('GET', '/users')).body.find((u: any) => u.username === 'staff1');
  assert.equal((await request('PATCH', `/users/${staffRow.id}`, { canViewMemberDetails: true })).status, 200);
  assert.equal((await request('GET', '/members/600', undefined, adminCookie)).status, 200);
  assert.equal((await request('GET', '/members/export.csv', undefined, adminCookie)).status, 200);

  // 4. Request Management: staff1 can approve in their group, CANNOT decline.
  await run(joinRequest(701));
  await run(joinRequest(702));
  const pending = await request('GET', '/members?status=pending', undefined, adminCookie);
  assert.equal(pending.status, 200);
  const req701 = pending.body.items.find((m: any) => m.telegram_id === 701).memberships.find((x: any) => x.status === 'pending');
  const req702 = pending.body.items.find((m: any) => m.telegram_id === 702).memberships.find((x: any) => x.status === 'pending');

  assert.equal((await request('POST', `/memberships/${req701.id}/approve`, undefined, adminCookie)).status, 200);
  assert.equal((await request('POST', `/memberships/${req702.id}/decline`, undefined, adminCookie)).status, 403);
  assert.equal((await request('POST', `/memberships/${req702.id}/decline`)).status, 200);

  // 5. Scheduled group broadcasts:
  const audience = await request('GET', `/schedules/audience?chatId=${GROUP.id}`, undefined, adminCookie);
  assert.equal(audience.status, 200);
  assert.ok(audience.body.reachable >= 1, 'user 600 is joined & reachable in GROUP');

  // Admin cannot schedule for unassigned group -100500 or Super Admin's private template.
  const pastIso = new Date(Date.now() - 1000).toISOString();
  assert.equal(
    (await request('POST', '/schedules', { chatId: -100500, templateId: staffTplId, scheduledAt: pastIso }, adminCookie)).status,
    403,
  );
  assert.equal(
    (await request('POST', '/schedules', { chatId: GROUP.id, templateId: superOnlyTpl.body.id, scheduledAt: pastIso }, adminCookie)).status,
    400,
  );

  // Admin schedules a daily template broadcast for GROUP due immediately -> scheduler delivers to reachable members & queues next day!
  calls.length = 0;
  const schedRes = await request(
    'POST',
    '/schedules',
    { chatId: GROUP.id, templateId: staffTplId, scheduledAt: pastIso, repeatMode: 'daily' },
    adminCookie,
  );
  assert.equal(schedRes.status, 200, JSON.stringify(schedRes.body));
  await scheduler.drain();

  const allScheds = (await request('GET', '/schedules', undefined, adminCookie)).body;
  const doneSched = allScheds.find((s: any) => s.id === schedRes.body.id);
  assert.equal(doneSched.status, 'completed');
  assert.ok(doneSched.sent_count >= 1);
  assert.equal(doneSched.failed_count, 0);
  // Daily repeat automatically created the next pending schedule!
  const nextDaily = allScheds.find((s: any) => s.id !== schedRes.body.id && s.status === 'pending' && s.repeat_mode === 'daily');
  assert.ok(nextDaily, 'daily schedule must auto-queue next day occurrence');
  assert.equal((await request('POST', `/schedules/${nextDaily.id}/cancel`, undefined, adminCookie)).status, 200);

  // Admin cannot delete schedule (Super Admin only), and when Super Admin disables scheduling, POST /schedules returns 403.
  assert.equal((await request('DELETE', `/schedules/${doneSched.id}`, undefined, adminCookie)).status, 403);
  assert.equal((await request('PATCH', `/users/${staffRow.id}`, { canScheduleMessages: false })).status, 200);
  assert.equal(
    (await request('POST', '/schedules', { chatId: GROUP.id, templateId: staffTplId, scheduledAt: pastIso }, adminCookie)).status,
    403,
  );

  // Super Admin soft-deletes schedule -> hidden from API, preserved in DB.
  assert.equal((await request('DELETE', `/schedules/${doneSched.id}`)).status, 200);
  const softSched = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM scheduled_messages WHERE id = $1', [doneSched.id]);
  assert.ok(softSched?.deleted_at, 'soft-deleted schedule must stay in DB');

  // 6. Super Admin can leave an unauthorized Telegram group and soft-delete it.
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100999, type: 'supergroup', title: 'Unauthorized Group' },
      from: { id: 9, is_bot: false, first_name: 'Stranger' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'member' },
    },
  } as unknown as Update);
  calls.length = 0;
  assert.equal((await request('POST', '/groups/-100999/leave')).status, 200);
  assert.ok(calls.some((c) => c.method === 'leaveChat' && c.payload.chat_id === -100999));
  const leftGrp = await db.one<{ deleted_at: Date | null; is_approved: boolean }>(
    'SELECT deleted_at, is_approved FROM groups WHERE chat_id = -100999',
  );
  assert.ok(leftGrp?.deleted_at);
  assert.equal(leftGrp?.is_approved, false);

  // 7. Second Admin (staff2) is completely isolated from staff1 & GROUP.
  const staff2 = await request('POST', '/users', { username: 'staff2', password: 'staff2password123', role: 'admin' });
  assert.equal(staff2.status, 200);
  const login2 = await request('POST', '/auth/login', { username: 'staff2', password: 'staff2password123' }, '');
  const admin2Cookie = String(login2.res.headers['set-cookie']).split(';')[0];
  staff2Cookie = admin2Cookie;

  assert.equal((await request('GET', '/groups', undefined, admin2Cookie)).body.length, 0);
  assert.equal((await request('GET', '/templates', undefined, admin2Cookie)).body.length, 0);
  assert.equal((await request('GET', '/members', undefined, admin2Cookie)).body.total, 0);
  assert.equal((await request('GET', '/chats', undefined, admin2Cookie)).body.total, 0);
  assert.equal((await request('GET', '/schedules', undefined, admin2Cookie)).body.length, 0);
  assert.equal((await request('GET', '/logs', undefined, admin2Cookie)).body.total, 0);
  assert.equal((await request('GET', '/dashboard', undefined, admin2Cookie)).body.totals.members, 0);

  // 8. Restrictions: member deletion, user/role management, and settings are all 403 for Admin.
  assert.equal((await request('DELETE', '/members/600', undefined, adminCookie)).status, 403);
  assert.equal((await request('GET', '/users', undefined, adminCookie)).status, 403);
  assert.equal((await request('POST', '/users', { username: 'rogue', password: 'password123', role: 'super_admin' }, adminCookie)).status, 403);
  assert.equal((await request('POST', '/auth/password', { currentPassword: 'staffpassword123', newPassword: 'newpassword123' }, adminCookie)).status, 403);

  // 9. Soft deletion keeps ALL portal-removed records safe in DB (templates, groups, users).
  assert.equal((await request('DELETE', `/templates/${staffTplId}`)).status, 200);
  assert.equal((await request('GET', `/templates/${staffTplId}`)).status, 404);
  const softTpl = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM templates WHERE id = $1', [staffTplId]);
  assert.ok(softTpl?.deleted_at, 'soft-deleted template must stay in DB');

  assert.equal((await request('DELETE', '/groups/-100500')).status, 200);
  const softGrp = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM groups WHERE chat_id = -100500');
  assert.ok(softGrp?.deleted_at, 'soft-deleted group must stay in DB');

  // 10. Super Admin user lifecycle + soft-delete user & recreate username.
  assert.equal((await request('PATCH', `/users/${staffRow.id}`, { role: 'super_admin' })).status, 200);
  assert.equal((await request('GET', '/users', undefined, adminCookie)).status, 200);

  assert.equal((await request('PATCH', `/users/${staffRow.id}`, { role: 'admin' })).status, 200);
  assert.equal((await request('GET', '/users', undefined, adminCookie)).status, 403);

  assert.equal((await request('PATCH', `/users/${staffRow.id}`, { password: 'resetpassword456' })).status, 200);
  assert.equal((await request('GET', '/auth/me', undefined, adminCookie)).status, 401);

  const relogin = await request('POST', '/auth/login', { username: 'staff1', password: 'resetpassword456' }, '');
  assert.equal(relogin.status, 200);
  const newAdminCookie = String(relogin.res.headers['set-cookie']).split(';')[0];

  assert.equal((await request('DELETE', `/users/${staffRow.id}`)).status, 200);
  assert.equal((await request('GET', '/auth/me', undefined, newAdminCookie)).status, 401);
  assert.equal((await request('POST', '/auth/login', { username: 'staff1', password: 'resetpassword456' }, '')).status, 401);
  const softUser = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM admins WHERE id = $1', [staffRow.id]);
  assert.ok(softUser?.deleted_at, 'soft-deleted admin must stay in DB');
  const recreated = await request('POST', '/users', { username: 'staff1', password: 'newstaffpassword123', role: 'admin' });
  assert.equal(recreated.status, 200);
  assert.notEqual(recreated.body.id, staffRow.id);
});

test('multi-bot: Super Admin manages multiple bots, Admin is blocked from bot management, and chats/groups/reachability stay isolated per bot', async () => {
  const superCookie = cookie;
  const adminCookie = staff2Cookie;

  // Admin CANNOT add, edit, restart, or delete bots (403).
  assert.equal((await request('POST', '/bots', { name: 'Rogue', token: '99999:ABCDEF12345' }, adminCookie)).status, 403);
  assert.equal((await request('PATCH', '/bots/1', { name: 'Hacked' }, adminCookie)).status, 403);
  assert.equal((await request('POST', '/bots/1/restart', undefined, adminCookie)).status, 403);
  assert.equal((await request('DELETE', '/bots/1', undefined, adminCookie)).status, 403);

  // Super Admin creates Bot #2.
  const createdBot = await request(
    'POST',
    '/bots',
    { name: 'Second Bot', token: '222222:SECOND_SECRET_TOKEN', mode: 'webhook', isActive: true },
    superCookie,
  );
  assert.equal(createdBot.status, 200, JSON.stringify(createdBot.body));
  const bot2Id: number = createdBot.body.id;
  assert.equal(createdBot.body.username, 'bot_222222');
  assert.equal('token_enc' in createdBot.body, false);
  assert.doesNotMatch(String(createdBot.body.token_hint), /SECOND_SECRET_TOKEN/);

  // Duplicate Telegram bot ID is rejected with 409.
  assert.equal(
    (await request('POST', '/bots', { name: 'Dup Bot', token: '222222:OTHER_TOKEN' }, superCookie)).status,
    409,
  );

  // Register a fake runtime for Bot #2.
  const calls2: { method: string; payload: any }[] = [];
  const api2 = createApi('222222:SECOND_SECRET_TOKEN');
  api2.config.use(async (_prev, method, payload) => {
    calls2.push({ method, payload });
    const results: Record<string, unknown> = {
      sendMessage: { message_id: ++sentId },
      getChat: { id: typeof payload?.chat_id === 'number' ? payload.chat_id : -100888, type: 'supergroup', title: 'Bot 2 Group' },
      getChatMember: { status: 'administrator', can_invite_users: true },
    };
    return { ok: true, result: results[method] ?? true } as any;
  });
  const bot2Ctx: BotContext = {
    botId: bot2Id,
    api: api2,
    info: { id: 222222, username: 'bot_222222', name: 'Bot 222222' },
    error: null,
  };
  const secret2Row = await db.one<{ webhook_secret: string }>('SELECT webhook_secret FROM bots WHERE id = $1', [bot2Id]);
  const reg2 = bots.registerFake(bot2Id, bot2Ctx, { mode: 'webhook', webhookSecret: secret2Row!.webhook_secret });

  // Per-bot webhook endpoint validates Bot #2's own secret.
  const whBad = await app.inject({
    method: 'POST',
    url: `/telegram/webhook/${bot2Id}`,
    headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
    payload: { update_id: ++updateId },
  });
  assert.equal(whBad.statusCode, 401);
  const whOk = await app.inject({
    method: 'POST',
    url: `/telegram/webhook/${bot2Id}`,
    headers: { 'x-telegram-bot-api-secret-token': secret2Row!.webhook_secret },
    payload: { update_id: ++updateId },
  });
  assert.equal(whOk.statusCode, 200);

  // Connect Group -100888 specifically under Bot #2 and filter groups by botId.
  const g2 = await request('POST', '/groups', { chat: '-100888', botId: bot2Id }, superCookie);
  assert.equal(g2.status, 200, JSON.stringify(g2.body));
  assert.equal(g2.body.bot_id, bot2Id);
  const b2Groups = await request('GET', `/groups?botId=${bot2Id}`, undefined, superCookie);
  assert.deepEqual(b2Groups.body.map((g: any) => g.chat_id), [-100888]);
  assert.ok(calls2.some((c) => c.method === 'getChat' && c.payload.chat_id === -100888));

  // Same user (888) chats with Bot #1 and Bot #2 separately, then blocks Bot #2 only!
  await run(incoming(888, { text: '/start' }));
  await run(incoming(888, { text: 'Hello Bot One' }));
  await reg2.handle(incoming(888, { text: '/start' }));
  await reg2.handle(incoming(888, { text: 'Hello Bot Two' }));
  await reg2.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: 888, type: 'private', first_name: 'Chat' },
      from: { id: 888, is_bot: false, first_name: 'Chat' },
      date: now(),
      old_chat_member: { status: 'member' },
      new_chat_member: { status: 'kicked' },
    },
  } as unknown as Update);

  const t1 = (await request('GET', `/chats/888?botId=1`, undefined, superCookie)).body;
  const t2 = (await request('GET', `/chats/888?botId=${bot2Id}`, undefined, superCookie)).body;
  assert.equal(t1.bot.id, 1);
  assert.equal(t2.bot.id, bot2Id);
  assert.equal(t1.member.reachability, 'reachable');
  assert.equal(t2.member.reachability, 'blocked');
  assert.ok(t1.messages.some((m: any) => m.text === 'Hello Bot One'));
  assert.ok(!t1.messages.some((m: any) => m.text === 'Hello Bot Two'));
  assert.ok(t2.messages.some((m: any) => m.text === 'Hello Bot Two'));
  assert.ok(!t2.messages.some((m: any) => m.text === 'Hello Bot One'));

  // Status summary reports both bots online.
  const st = (await request('GET', '/status', undefined, superCookie)).body;
  assert.equal(st.botsSummary.total, 2);
  assert.equal(st.botsSummary.online, 2);

  // Super Admin can edit, pause, and soft-delete Bot #2 (DB row preserved).
  assert.equal((await request('PATCH', `/bots/${bot2Id}`, { name: 'Bot Two Renamed', isActive: false }, superCookie)).status, 200);
  assert.equal((await request('DELETE', `/bots/${bot2Id}`, undefined, superCookie)).status, 200);
  const dbBot2 = await db.one<{ deleted_at: Date | null; name: string }>('SELECT deleted_at, name FROM bots WHERE id = $1', [bot2Id]);
  assert.ok(dbBot2?.deleted_at, 'soft-deleted bot must remain preserved in DB');
  assert.equal(dbBot2?.name, 'Bot Two Renamed');
});

test('audit logs: Super Admin sees every Admin & Super Admin action with filters and CSV export; Admins are blocked (403)', async () => {
  // Admin cannot access audit logs or export CSV.
  assert.equal((await request('GET', '/audit-logs', undefined, staff2Cookie)).status, 403);
  assert.equal((await request('GET', '/audit-logs/export.csv', undefined, staff2Cookie)).status, 403);

  // Super Admin sees comprehensive activity from both Super Admin and Admin across all categories.
  const all = await request('GET', '/audit-logs?pageSize=100');
  assert.equal(all.status, 200, JSON.stringify(all.body));
  const actions = new Set(all.body.items.map((i: any) => i.action));
  assert.equal(actions.has('auth.login_failed'), false, 'Failed/unauthenticated login attempts must not be tracked');
  assert.equal(
    all.body.items.some((i: any) => i.actor_role === 'anonymous' || i.actor_id === null),
    false,
    'Unknown/unauthenticated actors must not appear in audit logs',
  );
  for (const expected of [
    'auth.login',
    'bot.created',
    'bot.updated',
    'bot.deleted',
    'group.added',
    'group.approved',
    'group.updated',
    'group.deleted',
    'template.created',
    'template.updated',
    'template.deleted',
    'image.uploaded',
    'chat.replied',
    'request.approved',
    'request.declined',
    'member.exported_csv',
    'member.deleted',
    'schedule.created',
    'schedule.cancelled',
    'schedule.deleted',
    'user.created',
    'user.updated',
    'user.deleted',
  ]) {
    assert.ok(actions.has(expected), `Expected audit log to contain action "${expected}"`);
  }

  // Filter by actor=staff1 shows actions performed by that Admin (even after soft-deletion!).
  const staffLogs = await request('GET', '/audit-logs?actor=staff1&pageSize=100');
  assert.equal(staffLogs.status, 200);
  assert.ok(staffLogs.body.total > 0);
  assert.ok(staffLogs.body.items.every((i: any) => i.actor_username === 'staff1'));
  assert.ok(staffLogs.body.items.some((i: any) => i.action === 'chat.replied'));
  assert.ok(staffLogs.body.items.some((i: any) => i.action === 'schedule.created'));

  // Filter by category=bots and search term.
  const botLogs = await request('GET', '/audit-logs?category=bots&search=Second%20Bot');
  assert.equal(botLogs.status, 200);
  assert.ok(botLogs.body.total >= 1);
  assert.ok(botLogs.body.items.every((i: any) => i.category === 'bots'));

  // Ensure secrets (passwords or raw bot tokens) are NEVER stored in audit logs.
  const serialized = JSON.stringify(all.body.items);
  assert.doesNotMatch(serialized, /SECOND_SECRET_TOKEN/);
  assert.doesNotMatch(serialized, /staffpassword123/);

  // CSV export works for Super Admin.
  const csv = await request('GET', '/audit-logs/export.csv?category=bots');
  assert.equal(csv.status, 200);
  assert.match(String(csv.body), /actor_username,actor_role,category,action/);
  assert.match(String(csv.body), /bot\.created/);
});

test('emoji human verification: Start button sends 4 randomized emoji buttons, retries on wrong tap, delivers reply & approves join on correct tap', async () => {
  const verifyTpl = await request('POST', '/templates', {
    name: 'Emoji Verify Template',
    body: 'Welcome {first_name}! Click below to verify.',
    imageId: null,
    buttons: [],
    startButtonEnabled: true,
    startButtonText: '✅ Verify Human',
    startReply: '🎉 Verified {first_name}! Welcome to {group_name}.',
    verifyEnabled: true,
    verifyPrompt: 'Aap human hain ya bot? Kripya is emoji ko select karein: {emoji}',
    verifyWrongText: '❌ Galat emoji! Dobara try karein.',
    verifyEmojis: ['🍎', '🍉', '🥭', '🍍', '🍌', '🥥'],
    verifyApproveJoin: true,
    isActive: true,
  });
  assert.equal(verifyTpl.status, 200, JSON.stringify(verifyTpl.body));
  const vId: number = verifyTpl.body.id;

  // Assign verification template to GROUP with manual approval so verification approves the join!
  assert.equal((await request('PATCH', `/groups/${GROUP.id}`, { templateId: vId, autoSend: true, autoApprove: false })).status, 200);

  // User 811 requests to join -> gets welcome with Start button, stays pending.
  await run(joinRequest(811));
  const pre811 = (await request('GET', '/members/811')).body;
  assert.equal(pre811.memberships[0].status, 'pending');

  // User 811 taps Start button -> receives 4-emoji verification challenge (NOT the follow-up yet!).
  const startCalls = await run(startMessage(811, `/start w_${vId}`));
  assert.deepEqual(startCalls, ['sendMessage']);
  const challengePayload = calls[0].payload;
  assert.match(challengePayload.text, /Aap human hain ya bot/);
  const rowButtons = challengePayload.reply_markup.inline_keyboard[0];
  assert.equal(rowButtons.length, 4);

  // Fetch active challenge from DB to find wrong vs right index.
  const ch1 = await db.one<{ id: number; target_emoji: string; options: string[] }>(
    `SELECT id, target_emoji, options FROM verification_challenges WHERE telegram_id = 811 AND status = 'pending' ORDER BY id DESC LIMIT 1`,
  );
  assert.ok(ch1);
  const wrongIdx = ch1!.options.findIndex((e) => e !== ch1!.target_emoji);

  // Tap WRONG emoji -> answers callback with wrong alert, clears markup, and sends a fresh 4-emoji challenge!
  const wrongCalls = await run({
    update_id: ++updateId,
    callback_query: {
      id: 'cb_wrong',
      from: { id: 811, is_bot: false, first_name: 'Asha' },
      message: { message_id: sentId, chat: { id: 811, type: 'private' }, date: now() },
      chat_instance: 'ci',
      data: `ev:${ch1!.id}:${wrongIdx}`,
    },
  } as unknown as Update);
  assert.ok(wrongCalls.includes('answerCallbackQuery'));
  assert.ok(wrongCalls.includes('sendMessage'));
  assert.match(calls.find((c) => c.method === 'answerCallbackQuery')!.payload.text, /Galat emoji/);

  // Fetch the newly generated challenge and tap the CORRECT emoji!
  const ch2 = await db.one<{ id: number; target_emoji: string; options: string[] }>(
    `SELECT id, target_emoji, options FROM verification_challenges WHERE telegram_id = 811 AND status = 'pending' ORDER BY id DESC LIMIT 1`,
  );
  assert.ok(ch2 && ch2.id !== ch1!.id);
  const rightIdx = ch2!.options.findIndex((e) => e === ch2!.target_emoji);

  const rightCalls = await run({
    update_id: ++updateId,
    callback_query: {
      id: 'cb_right',
      from: { id: 811, is_bot: false, first_name: 'Asha' },
      message: { message_id: sentId, chat: { id: 811, type: 'private' }, date: now() },
      chat_instance: 'ci',
      data: `ev:${ch2!.id}:${rightIdx}`,
    },
  } as unknown as Update);
  assert.ok(rightCalls.includes('answerCallbackQuery'));
  assert.ok(rightCalls.includes('sendMessage'));
  assert.ok(rightCalls.includes('approveChatJoinRequest'), 'correct emoji must approve pending join request when verifyApproveJoin is on');
  const replyCall = calls.find((c) => c.method === 'sendMessage')!;
  assert.match(replyCall.payload.text, /Verified/);

  const post811 = (await request('GET', '/members/811')).body;
  assert.equal(post811.memberships[0].status, 'joined');

  // Bot profile photo upload endpoint: Admin gets 403, Super Admin succeeds & writes audit log.
  const makePhotoReq = async (authCookie: string) => {
    const form = new FormData();
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    form.append('file', new Blob([new Uint8Array(jpg)], { type: 'image/jpeg' }), 'logo.jpg');
    const encoded = new Response(form);
    return app.inject({
      method: 'POST',
      url: '/api/bots/1/photo',
      headers: { cookie: authCookie, 'x-requested-with': 'admin', 'content-type': encoded.headers.get('content-type')! },
      payload: Buffer.from(await encoded.arrayBuffer()),
    });
  };
  assert.equal((await makePhotoReq(staff2Cookie)).statusCode, 403);
  assert.equal((await makePhotoReq(cookie)).statusCode, 200);
  const photoAudit = await request('GET', '/audit-logs?category=bots&search=profile%20photo');
  assert.ok(photoAudit.body.total >= 1);
});

test('group broadcasts: posts rich text + image + link buttons directly to selected groups, enforces RBAC, supports scheduling/cancel/soft-delete & audit logs', async () => {
  // Admin (staff2) has canBroadcastGroups=false by default -> 403.
  assert.equal(
    (
      await request(
        'POST',
        '/broadcasts',
        { groupIds: [GROUP.id], body: 'Unauthorized post' },
        staff2Cookie,
      )
    ).status,
    403,
  );

  // Connect a second approved group on Bot #1.
  const grp2 = await request('POST', '/groups', { chat: '-100777' });
  assert.equal(grp2.status, 200, JSON.stringify(grp2.body));

  // Upload an image for the broadcast.
  const form = new FormData();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
  form.append('file', new Blob([new Uint8Array(png)]), 'promo.png');
  const encoded = new Response(form);
  const imgRes = await app.inject({
    method: 'POST',
    url: '/api/images',
    headers: { cookie, 'x-requested-with': 'admin', 'content-type': encoded.headers.get('content-type')! },
    payload: Buffer.from(await encoded.arrayBuffer()),
  });
  assert.equal(imgRes.statusCode, 200);
  const imgId: number = imgRes.json().id;

  // Send an immediate rich-text + image + button + silent + pinned broadcast to BOTH groups!
  calls.length = 0;
  const sent = await request('POST', '/broadcasts', {
    title: 'Match Day Promo',
    groupIds: [GROUP.id, -100777],
    body: '🔥 <b>Big Match</b> in {group_name}!\n<blockquote>Join now</blockquote>',
    imageId: imgId,
    buttons: [{ text: 'Visit Site', url: 'https://example.com' }],
    disableNotification: true,
    pinMessage: true,
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.status, 'completed');
  assert.equal(sent.body.total_groups, 2);
  assert.equal(sent.body.sent_count, 2);
  assert.equal(sent.body.failed_count, 0);
  assert.equal(sent.body.deliveries.length, 2);

  const photoCalls = calls.filter((c) => c.method === 'sendPhoto');
  const pinCalls = calls.filter((c) => c.method === 'pinChatMessage');
  assert.equal(photoCalls.length, 2);
  assert.equal(pinCalls.length, 2);
  assert.equal(photoCalls[0].payload.chat_id, GROUP.id);
  assert.equal(photoCalls[0].payload.disable_notification, true);
  assert.match(photoCalls[0].payload.caption, /<b>Big Match<\/b> in Test &lt;Group&gt;!/);
  assert.equal(photoCalls[0].payload.reply_markup.inline_keyboard[0][0].url, 'https://example.com');
  // Second group reuses the cached Telegram file_id!
  assert.equal(photoCalls[1].payload.chat_id, -100777);
  assert.equal(photoCalls[1].payload.photo, 'FILE123');

  // Schedule a future group broadcast, cancel it, and soft-delete it (DB row preserved).
  const futureIso = new Date(Date.now() + 60 * 60_000).toISOString();
  const schedBc = await request('POST', '/broadcasts', {
    title: 'Future Post',
    groupIds: [GROUP.id],
    body: 'Scheduled announcement',
    scheduledAt: futureIso,
  });
  assert.equal(schedBc.status, 200, JSON.stringify(schedBc.body));
  assert.equal(schedBc.body.status, 'pending');

  const cancelled = await request('POST', `/broadcasts/${schedBc.body.id}/cancel`);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');

  // Admin cannot delete broadcasts (403); Super Admin soft-deletes cleanly.
  assert.equal((await request('DELETE', `/broadcasts/${schedBc.body.id}`, undefined, staff2Cookie)).status, 403);
  assert.equal((await request('DELETE', `/broadcasts/${schedBc.body.id}`)).status, 200);
  const softBc = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM broadcasts WHERE id = $1', [schedBc.body.id]);
  assert.ok(softBc?.deleted_at, 'soft-deleted broadcast must stay preserved in DB');

  // Audit logs capture broadcast actions.
  const bcAudit = await request('GET', '/audit-logs?category=broadcasts');
  assert.equal(bcAudit.status, 200);
  const bcActions = new Set(bcAudit.body.items.map((i: any) => i.action));
  assert.ok(bcActions.has('broadcast.created'));
  assert.ok(bcActions.has('broadcast.cancelled'));
  assert.ok(bcActions.has('broadcast.deleted'));
});

test('group template permission & group-wise Inbox filter: Super Admin enables template assignment for Admin and Inbox filters by group', async () => {
  // Find staff2 user row.
  const staff2Row = (await request('GET', '/users')).body.find((u: any) => u.username === 'staff2');
  assert.ok(staff2Row);

  // Assign GROUP (-100123) to staff2 with canManageGroupTemplates=false initially.
  assert.equal((await request('PATCH', `/users/${staff2Row.id}`, { groupIds: [GROUP.id], canManageGroupTemplates: false })).status, 200);

  // staff2 creates their own template.
  const ownTpl = await request(
    'POST',
    '/templates',
    {
      name: 'Staff2 Welcome',
      body: 'Hello from Staff2, {first_name}!',
      imageId: null,
      buttons: [],
      startButtonEnabled: false,
      startButtonText: '',
      startReply: '',
      isActive: true,
    },
    staff2Cookie,
  );
  assert.equal(ownTpl.status, 200, JSON.stringify(ownTpl.body));

  // While canManageGroupTemplates=false, staff2 gets 403 trying to set template on GROUP.
  assert.equal(
    (await request('PATCH', `/groups/${GROUP.id}`, { templateId: ownTpl.body.id }, staff2Cookie)).status,
    403,
  );

  // Super Admin enables canManageGroupTemplates=true for staff2.
  assert.equal((await request('PATCH', `/users/${staff2Row.id}`, { canManageGroupTemplates: true })).status, 200);

  // Now staff2 CAN assign their own template & toggle autoSend on GROUP, but STILL cannot change autoApprove or unassigned group -100777!
  const okAssign = await request('PATCH', `/groups/${GROUP.id}`, { templateId: ownTpl.body.id, autoSend: true }, staff2Cookie);
  assert.equal(okAssign.status, 200, JSON.stringify(okAssign.body));
  assert.equal(okAssign.body.template_id, ownTpl.body.id);

  assert.equal((await request('PATCH', `/groups/${GROUP.id}`, { autoApprove: true }, staff2Cookie)).status, 403);
  assert.equal((await request('PATCH', `/groups/-100777`, { templateId: ownTpl.body.id }, staff2Cookie)).status, 403);

  // Group-wise Inbox filter (?groupId=...) scopes chats strictly to members of that group.
  const grpChats = await request('GET', `/chats?groupId=${GROUP.id}`);
  assert.equal(grpChats.status, 200);
  assert.ok(grpChats.body.total >= 1);
  const emptyGrpChats = await request('GET', `/chats?groupId=-100777`);
  assert.equal(emptyGrpChats.status, 200);
  assert.equal(emptyGrpChats.body.total, 0);
});

test('admin self-service group addition: Admin can add and auto-approve groups up to max_groups without Super Admin approval, cannot exceed limit or hijack existing groups', async () => {
  const staff2Row = (await request('GET', '/users')).body.find((u: any) => u.username === 'staff2');
  // Increase staff2 maxGroups from 1 to 2 (already has GROUP -100123 -> 1 slot free!).
  assert.equal((await request('PATCH', `/users/${staff2Row.id}`, { maxGroups: 2 })).status, 200);

  // Admin cannot hijack a group already owned/approved by Super Admin (-100777) -> 409!
  assert.equal((await request('POST', '/groups', { chat: '-100777' }, staff2Cookie)).status, 409);

  // Admin CAN add a brand-new group (-100666) -> automatically approved & assigned to staff2!
  const selfAdded = await request('POST', '/groups', { chat: '-100666' }, staff2Cookie);
  assert.equal(selfAdded.status, 200, JSON.stringify(selfAdded.body));
  assert.equal(selfAdded.body.chat_id, -100666);
  assert.equal(selfAdded.body.is_approved, true);

  // Admin can create invite link & refresh their own newly added group!
  assert.equal((await request('POST', '/groups/-100666/invite-link', undefined, staff2Cookie)).status, 200);
  assert.equal((await request('POST', '/groups/-100666/refresh', undefined, staff2Cookie)).status, 200);

  // Now staff2 has 2 / 2 groups -> adding a 3rd group (-100667) is blocked with 403!
  assert.equal((await request('POST', '/groups', { chat: '-100667' }, staff2Cookie)).status, 403);
});

test('telegram auto-claim: when Admin adds bot in Telegram, group auto-appears in portal within limit, and waits for Super Admin once limit is hit', async () => {
  const staff2Row = (await request('GET', '/users')).body.find((u: any) => u.username === 'staff2');
  // Link staff2's Telegram handle (@staff2_tg) and raise maxGroups from 2 to 3 (currently 2 / 3 -> 1 free slot!).
  assert.equal(
    (await request('PATCH', `/users/${staff2Row.id}`, { maxGroups: 3, telegramUsername: '@staff2_tg' })).status,
    200,
  );

  // 1. staff2 adds the bot to a brand-new Telegram group (-100910) -> within limit (3/3), auto-approved & auto-assigned!
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100910, type: 'supergroup', title: 'Auto Added Group' },
      from: { id: 9100, is_bot: false, first_name: 'Staff2', username: 'staff2_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);

  const staff2GroupsAfter = (await request('GET', '/groups', undefined, staff2Cookie)).body;
  const autoGrp = staff2GroupsAfter.find((g: any) => g.chat_id === -100910);
  assert.ok(autoGrp, 'Telegram-added group within limit must automatically appear in Admin portal');
  assert.equal(autoGrp.is_approved, true);

  // 2. Now staff2 is at 3 / 3 limit -> adding another Telegram group (-100911) must NOT auto-add; it waits for Super Admin!
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100911, type: 'supergroup', title: 'Over Limit Group' },
      from: { id: 9100, is_bot: false, first_name: 'Staff2', username: 'staff2_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);

  const staff2GroupsOverflow = (await request('GET', '/groups', undefined, staff2Cookie)).body;
  assert.equal(
    staff2GroupsOverflow.some((g: any) => g.chat_id === -100911),
    false,
    'Over-limit group must NOT auto-appear for Admin',
  );
  const superGroups = (await request('GET', '/groups')).body;
  const heldGrp = superGroups.find((g: any) => g.chat_id === -100911);
  assert.ok(heldGrp, 'Super Admin must see over-limit group');
  assert.equal(heldGrp.is_approved, false, 'Over-limit group must stay awaiting Super Admin approval');

  // Audit logs record both group.auto_added and group.limit_reached!
  const grpAudit = await request('GET', '/audit-logs?category=groups&pageSize=50');
  const actions = new Set(grpAudit.body.items.map((i: any) => i.action));
  assert.ok(actions.has('group.auto_added'));
  assert.ok(actions.has('group.limit_reached'));

  // 3. Re-adding the bot to an existing previously-approved unassigned group (-100777) when Admin has room also auto-assigns it!
  assert.equal((await request('PATCH', `/users/${staff2Row.id}`, { maxGroups: 4 })).status, 200);
  await handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100777, type: 'channel', title: 'Group -100777' },
      from: { id: 9100, is_bot: false, first_name: 'Staff2', username: 'staff2_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  const staff2GroupsReadded = (await request('GET', '/groups', undefined, staff2Cookie)).body;
  assert.ok(
    staff2GroupsReadded.some((g: any) => g.chat_id === -100777),
    'Re-adding bot to previously unassigned approved group within limit must auto-assign it to Admin',
  );
});

test('multi-admin multi-bot: assigned bots require owner Telegram @username to auto-connect groups and enforce total max_groups across all bots', async () => {
  // Create Client A (@alice_tg, maxGroups=2) and Client B (@bob_tg, maxGroups=3).
  const createA = await request('POST', '/users', {
    username: 'clientA',
    password: 'password123',
    role: 'admin',
    maxGroups: 2,
    telegramUsername: '@alice_tg',
  });
  assert.equal(createA.status, 200, JSON.stringify(createA.body));
  const clientAId: number = createA.body.id;

  const createB = await request('POST', '/users', {
    username: 'clientB',
    password: 'password123',
    role: 'admin',
    maxGroups: 3,
    telegramUsername: 'bob_tg',
  });
  assert.equal(createB.status, 200, JSON.stringify(createB.body));
  const clientBId: number = createB.body.id;

  const loginA = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '10.0.0.36',
    headers: { 'x-requested-with': 'admin' },
    payload: { username: 'clientA', password: 'password123' },
  });
  assert.equal(loginA.statusCode, 200);
  const cookieA = String(loginA.headers['set-cookie']).split(';')[0];
  const loginB = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '10.0.0.37',
    headers: { 'x-requested-with': 'admin' },
    payload: { username: 'clientB', password: 'password123' },
  });
  assert.equal(loginB.statusCode, 200);
  const cookieB = String(loginB.headers['set-cookie']).split(';')[0];

  // Helper to create & register a dedicated fake bot assigned to an Admin.
  async function createAssignedBot(name: string, tgId: number, ownerAdminId: number) {
    const token = `${tgId}:TOKEN_${tgId}`;
    const res = await request('POST', '/bots', { name, token, mode: 'polling', isActive: true, ownerAdminId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.owner_admin_id, ownerAdminId);
    const fakeApi = createApi(token);
    fakeApi.config.use(async (_prev, method, payload) => {
      const results: Record<string, unknown> = {
        sendMessage: { message_id: ++sentId },
        getChat: { id: typeof payload?.chat_id === 'number' ? payload.chat_id : -100599, type: 'supergroup', title: `Chat ${payload?.chat_id}` },
        getChatMember: { status: 'administrator', can_invite_users: true },
      };
      return { ok: true, result: results[method] ?? true } as any;
    });
    const ctx: BotContext = {
      botId: res.body.id,
      api: fakeApi,
      info: { id: tgId, username: `bot_${tgId}`, name },
      error: null,
    };
    const reg = bots.registerFake(res.body.id, ctx, { mode: 'polling' });
    return { id: res.body.id as number, handle: reg.handle };
  }

  const botA1 = await createAssignedBot('Alice Bot 1', 301001, clientAId);
  const botA2 = await createAssignedBot('Alice Bot 2', 301002, clientAId);
  const botB1 = await createAssignedBot('Bob Bot 1', 302001, clientBId);

  // Super Admin's /users shows each Admin's assigned bots.
  const usersRes = await request('GET', '/users');
  const rowA = usersRes.body.find((u: any) => u.id === clientAId);
  const rowB = usersRes.body.find((u: any) => u.id === clientBId);
  assert.deepEqual(rowA.bots.map((b: any) => b.id), [botA1.id, botA2.id]);
  assert.deepEqual(rowB.bots.map((b: any) => b.id), [botB1.id]);

  // Bot list is strictly Super Admin only (403 for Clients/Admins).
  assert.equal((await request('GET', '/bots', undefined, cookieA)).status, 403);
  assert.equal((await request('GET', '/bots', undefined, cookieB)).status, 403);

  // Client A cannot manually add a group using Client B's bot (403).
  const stealBot = await request('POST', '/groups', { chat: '-100599', botId: botB1.id }, cookieA);
  assert.equal(stealBot.status, 403);

  // 1. Unauthorized Telegram user (@stranger) adds Alice's Bot A1 -> HELD (NOT on Alice's portal).
  await botA1.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100501, type: 'supergroup', title: 'Stranger Group' },
      from: { id: 88001, is_bot: false, first_name: 'Stranger', username: 'stranger' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  assert.equal((await request('GET', '/groups', undefined, cookieA)).body.length, 0);
  const heldStranger = (await request('GET', '/groups')).body.find((g: any) => g.chat_id === -100501);
  assert.ok(heldStranger);
  assert.equal(heldStranger.is_approved, false);

  // 2. Client B (@bob_tg) adds Client A's Bot A1 -> HELD (neither Alice nor Bob gets it!).
  await botA1.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100502, type: 'supergroup', title: 'Wrong Admin Group' },
      from: { id: 88002, is_bot: false, first_name: 'Bob', username: 'bob_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  assert.equal((await request('GET', '/groups', undefined, cookieA)).body.length, 0);
  assert.equal((await request('GET', '/groups', undefined, cookieB)).body.length, 0);

  // 3. Client A (@ALICE_TG, case-insensitive) adds Bot A1 to Group 1 -> AUTO-CONNECTED (1 / 2)!
  await botA1.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100503, type: 'supergroup', title: 'Alice Group 1' },
      from: { id: 88003, is_bot: false, first_name: 'Alice', username: 'ALICE_TG' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);

  // 4. Client A (@alice_tg) adds their SECOND bot (Bot A2) to Group 2 -> AUTO-CONNECTED (2 / 2 total limit)!
  await botA2.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100504, type: 'channel', title: 'Alice Group 2' },
      from: { id: 88003, is_bot: false, first_name: 'Alice', username: 'alice_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);

  const aliceGroups = (await request('GET', '/groups', undefined, cookieA)).body;
  assert.deepEqual(
    aliceGroups.map((g: any) => g.chat_id).sort((a: number, b: number) => a - b),
    [-100504, -100503],
  );
  assert.equal(aliceGroups.every((g: any) => g.is_approved === true), true);

  // 5. Client A (@alice_tg) adds Bot A2 to Group 3 -> TOTAL LIMIT (2 / 2) REACHED -> HELD for Super Admin!
  await botA2.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100505, type: 'supergroup', title: 'Alice Group 3 Over Limit' },
      from: { id: 88003, is_bot: false, first_name: 'Alice', username: 'alice_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  assert.equal((await request('GET', '/groups', undefined, cookieA)).body.length, 2);
  const heldLimit = (await request('GET', '/groups')).body.find((g: any) => g.chat_id === -100505);
  assert.ok(heldLimit);
  assert.equal(heldLimit.is_approved, false);

  // 6. Client B (@bob_tg) adds their assigned Bot B1 to Group B1 -> AUTO-CONNECTED for Bob only!
  await botB1.handle({
    update_id: ++updateId,
    my_chat_member: {
      chat: { id: -100506, type: 'supergroup', title: 'Bob Group 1' },
      from: { id: 88002, is_bot: false, first_name: 'Bob', username: 'bob_tg' },
      date: now(),
      old_chat_member: { status: 'left' },
      new_chat_member: { status: 'administrator', can_invite_users: true },
    },
  } as unknown as Update);
  const bobGroups = (await request('GET', '/groups', undefined, cookieB)).body;
  assert.deepEqual(bobGroups.map((g: any) => g.chat_id), [-100506]);
  assert.equal((await request('GET', '/groups', undefined, cookieA)).body.length, 2);

  // 7. Super Admin approving a held group on Client A's bot auto-assigns it to Client A (owner_admin_id).
  const approveHeld = await request('POST', '/groups/-100505/approve');
  assert.equal(approveHeld.status, 200);
  const aliceAfterApprove = (await request('GET', '/groups', undefined, cookieA)).body;
  assert.equal(aliceAfterApprove.some((g: any) => g.chat_id === -100505), true);
  assert.equal((await request('GET', '/groups', undefined, cookieB)).body.some((g: any) => g.chat_id === -100505), false);

  // Audit logs record unauthorized_adder too.
  const auditRes = await request('GET', '/audit-logs?category=groups&pageSize=50');
  assert.ok(auditRes.body.items.some((i: any) => i.action === 'group.unauthorized_adder'));
});

test('group description & pinned message control: edits description, posts/updates masked-link pinned message, handles /start grp_ deep link, and enforces RBAC', async () => {
  // Super Admin updates description on GROUP (-100123).
  calls.length = 0;
  const descRes = await request('PUT', `/groups/${GROUP.id}/description`, {
    description: 'Official group! Check pinned message to chat with Support.',
  });
  assert.equal(descRes.status, 200, JSON.stringify(descRes.body));
  assert.equal(descRes.body.description, 'Official group! Check pinned message to chat with Support.');
  assert.ok(
    calls.some(
      (c) =>
        c.method === 'setChatDescription' &&
        c.payload.chat_id === GROUP.id &&
        c.payload.description === 'Official group! Check pinned message to chat with Support.',
    ),
  );

  // Over 255 chars is rejected cleanly with 400.
  assert.equal((await request('PUT', `/groups/${GROUP.id}/description`, { description: 'x'.repeat(256) })).status, 400);

  // Post & pin a masked-link message + inline URL button (defaulting to group deep link).
  calls.length = 0;
  const pinRes = await request('PUT', `/groups/${GROUP.id}/pinned-message`, {
    text: 'Talk to <a href="{bot_link}"><b>{group_name}</b></a> directly!',
    buttonText: '💬 Chat with Support',
    buttonUrl: '',
    pin: true,
    disableNotification: true,
  });
  assert.equal(pinRes.status, 200, JSON.stringify(pinRes.body));
  const pinnedMsgId = Number(pinRes.body.pinned_message_id);
  assert.ok(pinnedMsgId > 0);
  const sendCall = calls.find((c) => c.method === 'sendMessage' && c.payload.chat_id === GROUP.id);
  assert.ok(sendCall, 'must call sendMessage');
  assert.match(String(sendCall!.payload.text), /<a href="https:\/\/t\.me\/test_bot\?start=grp_-100123"><b>Test &lt;Group&gt;<\/b><\/a>/);
  assert.equal(
    sendCall!.payload.reply_markup?.inline_keyboard?.[0]?.[0]?.url,
    'https://t.me/test_bot?start=grp_-100123',
  );
  assert.ok(calls.some((c) => c.method === 'pinChatMessage' && c.payload.message_id === pinnedMsgId));

  // Updating pinned message edits it IN PLACE (editMessageText) instead of sending a duplicate.
  calls.length = 0;
  const editPinRes = await request('PUT', `/groups/${GROUP.id}/pinned-message`, {
    text: 'Updated: <a href="{bot_link}">{group}</a>',
    buttonText: 'Open Chat',
    buttonUrl: '',
    pin: true,
    disableNotification: true,
  });
  assert.equal(editPinRes.status, 200, JSON.stringify(editPinRes.body));
  assert.equal(Number(editPinRes.body.pinned_message_id), pinnedMsgId);
  assert.ok(calls.some((c) => c.method === 'editMessageText' && c.payload.message_id === pinnedMsgId));
  assert.equal(calls.some((c) => c.method === 'sendMessage'), false);

  // Clicking the group deep link sends /start grp_-100123 -> bot welcomes user with that group's context.
  calls.length = 0;
  await handle(startMessage(99101, `/start grp_${GROUP.id}`));
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.chat_id === 99101));

  // Unpin & delete removes the pinned message cleanly.
  calls.length = 0;
  const delPinRes = await request('DELETE', `/groups/${GROUP.id}/pinned-message?deleteMessage=true`);
  assert.equal(delPinRes.status, 200, JSON.stringify(delPinRes.body));
  assert.equal(delPinRes.body.pinned_message_id, null);
  assert.ok(calls.some((c) => c.method === 'unpinChatMessage' && c.payload.message_id === pinnedMsgId));
  assert.ok(calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === pinnedMsgId));

  // RBAC: staff2 (who is NOT assigned to -100506) gets 403 when trying to update another Admin's group description.
  assert.equal(
    (await request('PUT', '/groups/-100506/description', { description: 'Hacked' }, staff2Cookie)).status,
    403,
  );
});

test('per-group separate private chats: same user clicking Group A and Group B on one bot gets separate Telegram topics & isolated Portal Inbox threads', async () => {
  // Connect two approved groups on the same Bot #1: Group Alpha (-100601) and Group Beta (-100602).
  assert.equal((await request('POST', '/groups', { chat: '-100601', botId: 1 })).status, 200);
  assert.equal((await request('POST', '/groups', { chat: '-100602', botId: 1 })).status, 200);
  await db.query(`UPDATE groups SET title = 'Group Alpha' WHERE chat_id = -100601`);
  await db.query(`UPDATE groups SET title = 'Group Beta' WHERE chat_id = -100602`);

  const userId = 99200;

  // 1. User clicks Group Alpha's pinned link -> bot creates topic for Group Alpha & greets inside it + sends 1-tap open link.
  calls.length = 0;
  await handle(startMessage(userId, '/start grp_-100601'));
  const topicACall = calls.find((c) => c.method === 'createForumTopic' && c.payload.chat_id === userId && c.payload.name === 'Group Alpha');
  assert.ok(topicACall, 'must create dedicated Telegram private topic for Group Alpha');
  const topicARow = await db.one<{ tg_thread_id: number }>(
    'SELECT tg_thread_id FROM chat_group_topics WHERE bot_id = 1 AND telegram_id = $1 AND group_chat_id = -100601',
    [userId],
  );
  const threadA = Number(topicARow?.tg_thread_id);
  assert.ok(threadA > 0);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.message_thread_id === threadA));
  assert.ok(
    calls.some(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.reply_markup?.inline_keyboard?.[0]?.[0]?.url === `https://t.me/test_bot/${threadA}`,
    ),
    'must send 1-tap jump button to Group Alpha topic',
  );

  // User writes inside Group Alpha topic.
  await handle({
    update_id: ++updateId,
    message: {
      message_id: ++incomingId,
      message_thread_id: threadA,
      date: now(),
      chat: { id: userId, type: 'private', first_name: 'MultiGroupUser' },
      from: { id: userId, is_bot: false, first_name: 'MultiGroupUser' },
      text: 'Hello from Group Alpha!',
    },
  } as unknown as Update);

  // 2. Same user clicks Group Beta's pinned link on the SAME bot -> bot creates a SEPARATE topic for Group Beta!
  calls.length = 0;
  await handle(startMessage(userId, '/start grp_-100602'));
  const topicBRow = await db.one<{ tg_thread_id: number }>(
    'SELECT tg_thread_id FROM chat_group_topics WHERE bot_id = 1 AND telegram_id = $1 AND group_chat_id = -100602',
    [userId],
  );
  const threadB = Number(topicBRow?.tg_thread_id);
  assert.ok(threadB > 0 && threadB !== threadA, 'Group Beta must have a distinct Telegram private topic ID');
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.message_thread_id === threadB));

  // User writes inside Group Beta topic.
  await handle({
    update_id: ++updateId,
    message: {
      message_id: ++incomingId,
      message_thread_id: threadB,
      date: now(),
      chat: { id: userId, type: 'private', first_name: 'MultiGroupUser' },
      from: { id: userId, is_bot: false, first_name: 'MultiGroupUser' },
      text: 'Hello from Group Beta!',
    },
  } as unknown as Update);

  // 3. Portal Inbox lists TWO SEPARATE threads for this same user (one for Alpha, one for Beta)!
  const listRes = await request('GET', `/chats?search=MultiGroupUser`);
  assert.equal(listRes.status, 200);
  const userThreads = listRes.body.items.filter((i: any) => i.telegram_id === userId);
  assert.equal(userThreads.length, 2, 'Inbox must show separate chat threads for Group Alpha and Group Beta');
  assert.deepEqual(
    userThreads.map((t: any) => Number(t.group_chat_id)).sort((a: number, b: number) => a - b),
    [-100602, -100601],
  );

  // 4. Opening Alpha thread shows ONLY Alpha messages; opening Beta thread shows ONLY Beta messages!
  const alphaThread = (await request('GET', `/chats/${userId}?botId=1&groupId=-100601`)).body;
  const betaThread = (await request('GET', `/chats/${userId}?botId=1&groupId=-100602`)).body;
  assert.equal(alphaThread.group?.title, 'Group Alpha');
  assert.equal(betaThread.group?.title, 'Group Beta');
  assert.ok(alphaThread.messages.some((m: any) => m.text === 'Hello from Group Alpha!'));
  assert.equal(alphaThread.messages.some((m: any) => m.text === 'Hello from Group Beta!'), false);
  assert.ok(betaThread.messages.some((m: any) => m.text === 'Hello from Group Beta!'));
  assert.equal(betaThread.messages.some((m: any) => m.text === 'Hello from Group Alpha!'), false);

  // 5. Replying in Alpha routes ONLY to threadA; replying in Beta routes ONLY to threadB!
  calls.length = 0;
  assert.equal((await request('POST', `/chats/${userId}/messages`, { botId: 1, groupId: -100601, text: 'Reply for Alpha' })).status, 200);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.message_thread_id === threadA && c.payload.text === 'Reply for Alpha'));

  calls.length = 0;
  assert.equal((await request('POST', `/chats/${userId}/messages`, { botId: 1, groupId: -100602, text: 'Reply for Beta' })).status, 200);
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.payload.message_thread_id === threadB && c.payload.text === 'Reply for Beta'));

  // Confirm replies stayed strictly inside their respective group threads.
  const alphaAfter = (await request('GET', `/chats/${userId}?botId=1&groupId=-100601`)).body;
  const betaAfter = (await request('GET', `/chats/${userId}?botId=1&groupId=-100602`)).body;
  assert.ok(alphaAfter.messages.some((m: any) => m.text === 'Reply for Alpha'));
  assert.equal(alphaAfter.messages.some((m: any) => m.text === 'Reply for Beta'), false);
  assert.ok(betaAfter.messages.some((m: any) => m.text === 'Reply for Beta'));
  assert.equal(betaAfter.messages.some((m: any) => m.text === 'Reply for Alpha'), false);

  // 6. RBAC isolation: assign ONLY Group Alpha to staff2 -> staff2 sees ONLY Alpha thread in Inbox and is blocked (403) on Beta!
  const usersList = (await request('GET', '/users')).body;
  const staff2 = usersList.find((u: any) => u.username === 'staff2');
  assert.equal((await request('PATCH', `/users/${staff2.id}`, { maxGroups: 10, groupIds: [...staff2.group_ids, -100601] })).status, 200);
  const staff2Chats = (await request('GET', '/chats?search=MultiGroupUser', undefined, staff2Cookie)).body;
  assert.equal(staff2Chats.items.length, 1, 'staff2 must see only their assigned Group Alpha thread');
  assert.equal(Number(staff2Chats.items[0].group_chat_id), -100601);
  const staff2RefId = staff2Chats.items[0].telegram_id;
  assert.equal((await request('GET', `/chats/${staff2RefId}?botId=1&groupId=-100601`, undefined, staff2Cookie)).status, 200);
  assert.equal((await request('GET', `/chats/${staff2RefId}?botId=1&groupId=-100602`, undefined, staff2Cookie)).status, 403);
});

test('role hierarchy (Super Admin -> Manager -> Admin): Manager has no Bots access, scoped Settings, and manages Admins only', async () => {
  // Super Admin creates a Manager account.
  const createMgr = await request('POST', '/users', {
    username: 'ManagerTest',
    password: 'Manager@123',
    role: 'manager',
  });
  assert.equal(createMgr.status, 200, JSON.stringify(createMgr.body));
  assert.equal(createMgr.body.role, 'manager');
  const mgrId: number = createMgr.body.id;

  // Manager signs in (use isolated IP to avoid sharing login rate limit with other tests).
  const loginMgr = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '10.0.0.41',
    headers: { 'x-requested-with': 'admin' },
    payload: { username: 'ManagerTest', password: 'Manager@123' },
  });
  assert.equal(loginMgr.statusCode, 200);
  const mgrCookie = String(loginMgr.headers['set-cookie']).split(';')[0];

  // Check /auth/me permissions: has settings:manage & users:manage, does NOT have bots:manage.
  const meMgr = (await request('GET', '/auth/me', undefined, mgrCookie)).body;
  assert.equal(meMgr.role, 'manager');
  assert.equal(meMgr.permissions.includes('bots:manage'), false, 'Manager must NOT have bots:manage');
  assert.equal(meMgr.permissions.includes('users:manage'), true, 'Manager must have users:manage');
  assert.equal(meMgr.permissions.includes('settings:manage'), true, 'Manager must have settings:manage');
  assert.equal(meMgr.permissions.includes('groups:manage'), true);

  // All Bots endpoints & /status are strictly 403 for Manager (zero bot info outside Super Admin).
  assert.equal(
    (await request('POST', '/bots', { name: 'Mgr Bot', token: '999999:BAD_TOKEN' }, mgrCookie)).status,
    403,
  );
  assert.equal((await request('PATCH', '/bots/1', { name: 'Hacked' }, mgrCookie)).status, 403);
  assert.equal((await request('POST', '/bots/1/restart', undefined, mgrCookie)).status, 403);
  assert.equal((await request('DELETE', '/bots/1', undefined, mgrCookie)).status, 403);
  assert.equal((await request('GET', '/bots', undefined, mgrCookie)).status, 403);
  assert.equal((await request('GET', '/status', undefined, mgrCookie)).status, 403);

  // Groups, Users, and Audit logs hide all bot details & bot audit entries from Manager.
  const mgrGroups = (await request('GET', '/groups', undefined, mgrCookie)).body;
  assert.equal(
    mgrGroups.every((g: any) => g.bot_name === null && g.bot_username === null),
    true,
    'Manager must not receive bot_name or bot_username on groups',
  );
  const mgrBotAudit = (await request('GET', '/audit-logs?category=bots', undefined, mgrCookie)).body;
  assert.equal(mgrBotAudit.items.length, 0, 'Manager must not see bots audit logs');

  // Users hierarchy: Manager ONLY sees Admin accounts (with bots hidden), cannot create/promote/edit/delete Super Admin or Manager.
  const mgrUsers = (await request('GET', '/users', undefined, mgrCookie)).body;
  assert.ok(mgrUsers.length > 0);
  assert.equal(mgrUsers.every((u: any) => u.role === 'admin'), true, 'Manager must only list Admin accounts');
  assert.equal(mgrUsers.every((u: any) => Array.isArray(u.bots) && u.bots.length === 0), true, 'Manager must not receive bots on user rows');

  assert.equal(
    (await request('POST', '/users', { username: 'rogue_super', password: 'password123', role: 'super_admin' }, mgrCookie)).status,
    403,
  );
  assert.equal(
    (await request('POST', '/users', { username: 'rogue_mgr', password: 'password123', role: 'manager' }, mgrCookie)).status,
    403,
  );

  // Manager CAN create, update, and remove an Admin account under them.
  const createdSubAdmin = await request(
    'POST',
    '/users',
    { username: 'sub_admin_1', password: 'password123', role: 'admin', maxGroups: 5 },
    mgrCookie,
  );
  assert.equal(createdSubAdmin.status, 200, JSON.stringify(createdSubAdmin.body));
  const subAdminId: number = createdSubAdmin.body.id;

  // Manager cannot promote that Admin to Manager or Super Admin.
  assert.equal((await request('PATCH', `/users/${subAdminId}`, { role: 'manager' }, mgrCookie)).status, 403);
  assert.equal((await request('PATCH', `/users/${subAdminId}`, { role: 'super_admin' }, mgrCookie)).status, 403);
  // Manager CAN update Admin settings (e.g. maxGroups).
  assert.equal((await request('PATCH', `/users/${subAdminId}`, { maxGroups: 8 }, mgrCookie)).status, 200);
  // Manager cannot edit or delete Super Admin (#1) or another Manager.
  assert.equal((await request('PATCH', '/users/1', { password: 'password999' }, mgrCookie)).status, 403);
  assert.equal((await request('DELETE', '/users/1', undefined, mgrCookie)).status, 403);
  // Manager CAN soft-delete an Admin under them.
  assert.equal((await request('DELETE', `/users/${subAdminId}`, undefined, mgrCookie)).status, 200);

  // Manager has operational visibility over groups, dashboard, members, and audit logs.
  assert.equal((await request('GET', '/groups', undefined, mgrCookie)).status, 200);
  assert.equal((await request('GET', '/dashboard', undefined, mgrCookie)).status, 200);
  assert.equal((await request('GET', '/audit-logs', undefined, mgrCookie)).status, 200);

  // Manager CAN change their own password via Settings.
  assert.equal(
    (await request('POST', '/auth/password', { currentPassword: 'Manager@123', newPassword: 'Manager@456' }, mgrCookie)).status,
    200,
  );

  // Super Admin can clean up ManagerTest.
  assert.equal((await request('DELETE', `/users/${mgrId}`)).status, 200);
});

test('voice notes: upload, byte-range stream, RBAC, voice-only & voice+caption broadcasts, and scheduled voice DMs', async () => {
  // Build a valid minimal OGG/Opus header buffer ("OggS" + "OpusHead").
  const oggBytes = Buffer.concat([
    Buffer.from('OggS'),
    Buffer.alloc(24, 0),
    Buffer.from('OpusHead'),
    Buffer.alloc(32, 1),
  ]);
  const boundary = '----VoiceTestBoundary99';
  const multipartBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="note.ogg"\r\nContent-Type: audio/ogg\r\n\r\n`,
    ),
    oggBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  // 1. Upload voice note via POST /api/voices?duration=14
  const uploadRes = await app.inject({
    method: 'POST',
    url: '/api/voices?duration=14',
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: multipartBody,
  });
  assert.equal(uploadRes.statusCode, 200, uploadRes.body);
  const uploaded = uploadRes.json() as { id: number; mime: string; duration_sec: number; size: number };
  assert.ok(uploaded.id > 0);
  assert.equal(uploaded.mime, 'audio/ogg');
  assert.equal(uploaded.duration_sec, 14);
  assert.equal(uploaded.size, oggBytes.length);

  // 2. Non-audio garbage upload is rejected cleanly with 400.
  const badBody = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="bad.txt"\r\nContent-Type: text/plain\r\n\r\nnot audio\r\n--${boundary}--\r\n`,
  );
  const badRes = await app.inject({
    method: 'POST',
    url: '/api/voices',
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: badBody,
  });
  assert.equal(badRes.statusCode, 400);

  // 3. Stream voice note via GET /api/voices/:id (full & Range 206) + RBAC isolation.
  const fullAudio = await app.inject({
    method: 'GET',
    url: `/api/voices/${uploaded.id}`,
    headers: { cookie },
  });
  assert.equal(fullAudio.statusCode, 200);
  assert.equal(fullAudio.headers['accept-ranges'], 'bytes');
  assert.equal(fullAudio.rawPayload.length, oggBytes.length);

  const rangeAudio = await app.inject({
    method: 'GET',
    url: `/api/voices/${uploaded.id}`,
    headers: { cookie, range: 'bytes=0-15' },
  });
  assert.equal(rangeAudio.statusCode, 206);
  assert.equal(rangeAudio.headers['content-range'], `bytes 0-15/${oggBytes.length}`);
  assert.equal(rangeAudio.rawPayload.length, 16);

  // Another Admin (staff2) cannot fetch a voice note they did not upload and are not linked to.
  const forbiddenVoice = await app.inject({
    method: 'GET',
    url: `/api/voices/${uploaded.id}`,
    headers: { cookie: staff2Cookie },
  });
  assert.equal(forbiddenVoice.statusCode, 403);

  // 4. Send a VOICE-ONLY group broadcast (no text body required!) to 2 groups (-100601, -100602)
  //    and confirm sendVoice is called twice AND reuses the cached Telegram file_id on the 2nd group!
  calls.length = 0;
  const bcRes = await request('POST', '/broadcasts', {
    title: 'Evening Voice Update',
    groupIds: [-100601, -100602],
    voiceId: uploaded.id,
    body: '',
    buttons: [{ text: 'Open Channel', url: 'https://t.me/test_bot' }],
  });
  assert.equal(bcRes.status, 200, JSON.stringify(bcRes.body));
  assert.equal(bcRes.body.status, 'completed');
  assert.equal(bcRes.body.sent_count, 2);
  assert.equal(bcRes.body.voice_id, uploaded.id);
  assert.equal(bcRes.body.voice_duration_sec, 14);

  const voiceCalls = calls.filter((c) => c.method === 'sendVoice');
  assert.equal(voiceCalls.length, 2, 'must call sendVoice for both target groups');
  assert.equal(voiceCalls[0].payload.duration, 14);
  assert.equal(
    voiceCalls[0].payload.reply_markup?.inline_keyboard?.[0]?.[0]?.text,
    'Open Channel',
  );
  // 1st call uploads InputFile, 2nd call reuses cached Telegram file_id string 'VOICE_FILE_123'!
  assert.notEqual(typeof voiceCalls[0].payload.voice, 'string');
  assert.equal(voiceCalls[1].payload.voice, 'VOICE_FILE_123');

  // 5. Send a VOICE + CAPTION group broadcast to Group Alpha (-100601).
  calls.length = 0;
  const bcCaptionRes = await request('POST', '/broadcasts', {
    groupIds: [-100601],
    voiceId: uploaded.id,
    body: 'Listen to <b>{group_name}</b> update!',
  });
  assert.equal(bcCaptionRes.status, 200, JSON.stringify(bcCaptionRes.body));
  const capVoiceCall = calls.find((c) => c.method === 'sendVoice');
  assert.ok(capVoiceCall);
  assert.equal(capVoiceCall.payload.voice, 'VOICE_FILE_123');
  assert.equal(capVoiceCall.payload.caption, 'Listen to <b>Group Alpha</b> update!');

  // 6. Schedule & run a VOICE NOTE DM (with caption) to reachable members of GROUP (-100123).
  // Ensure at least one reachable joined member exists in GROUP.
  await db.query(
    `INSERT INTO members (telegram_id, first_name, reachability) VALUES (88551, 'VoiceListener', 'reachable')
     ON CONFLICT (telegram_id) DO UPDATE SET reachability = 'reachable', deleted_at = NULL`,
  );
  await db.query(
    `INSERT INTO member_bots (bot_id, telegram_id, reachability) VALUES (1, 88551, 'reachable')
     ON CONFLICT (bot_id, telegram_id) DO UPDATE SET reachability = 'reachable'`,
  );
  await db.query(
    `INSERT INTO memberships (chat_id, telegram_id, status, source, joined_at)
     VALUES ($1, 88551, 'joined', 'test', now())
     ON CONFLICT (chat_id, telegram_id) DO UPDATE SET status = 'joined', deleted_at = NULL`,
    [GROUP.id],
  );

  calls.length = 0;
  const schedRes = await request('POST', '/schedules', {
    chatId: GROUP.id,
    voiceId: uploaded.id,
    customText: 'Hi {first_name}, quick voice update!',
    scheduledAt: new Date(Date.now() - 10_000).toISOString(),
    repeatMode: 'once',
  });
  assert.equal(schedRes.status, 200, JSON.stringify(schedRes.body));
  assert.equal(schedRes.body.voice_id, uploaded.id);
  assert.equal(schedRes.body.voice_duration_sec, 14);

  await scheduler.drain();
  const schedVoiceCall = calls.find((c) => c.method === 'sendVoice' && c.payload.chat_id === 88551);
  assert.ok(schedVoiceCall, 'scheduler must send voice note to reachable member');
  assert.equal(schedVoiceCall.payload.voice, 'VOICE_FILE_123');
  assert.equal(schedVoiceCall.payload.caption, 'Hi VoiceListener, quick voice update!');

  // Confirm outgoing voice note was recorded in chat_messages with kind = 'voice'.
  const chatRow = await db.one<{ kind: string; text: string }>(
    `SELECT kind, text FROM chat_messages WHERE bot_id = 1 AND telegram_id = 88551 AND source = 'scheduled' ORDER BY id DESC LIMIT 1`,
  );
  assert.equal(chatRow?.kind, 'voice');
  assert.equal(chatRow?.text, 'Hi VoiceListener, quick voice update!');
});

test('inbox media replies: send voice notes, photos, videos, and document attachments in chat threads with RBAC & topic routing', async () => {
  const userId = 99200; // Existing reachable member with Group Alpha (-100601) and Group Beta (-100602) topics.
  const topicRow = await db.one<{ tg_thread_id: number }>(
    'SELECT tg_thread_id FROM chat_group_topics WHERE bot_id = 1 AND telegram_id = $1 AND group_chat_id = -100601',
    [userId],
  );
  const alphaThreadId = Number(topicRow?.tg_thread_id);
  assert.ok(alphaThreadId > 0);

  const buildMultipart = (
    filename: string,
    mime: string,
    content: Buffer,
    fields: Record<string, string> = {},
  ) => {
    const boundary = '----InboxMediaTestBoundary77';
    const parts: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
      ),
    );
    parts.push(content);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    return {
      boundary,
      payload: Buffer.concat(parts),
    };
  };

  // 1. Send a Voice Note reply inside Group Alpha thread (-100601) with caption & duration.
  const oggBytes = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24, 0), Buffer.from('OpusHead'), Buffer.alloc(20, 2)]);
  const voiceReq = buildMultipart('voice.ogg', 'audio/ogg', oggBytes, { caption: 'Quick voice reply' });
  calls.length = 0;
  const vRes = await app.inject({
    method: 'POST',
    url: `/api/chats/${userId}/media?kind=voice&botId=1&groupId=-100601&duration=9`,
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${voiceReq.boundary}`,
    },
    payload: voiceReq.payload,
  });
  assert.equal(vRes.statusCode, 200, vRes.body);
  assert.equal(vRes.json().kind, 'voice');
  const voiceCall = calls.find((c) => c.method === 'sendVoice');
  assert.ok(voiceCall, 'must call Telegram sendVoice');
  assert.equal(voiceCall.payload.message_thread_id, alphaThreadId);
  assert.equal(voiceCall.payload.duration, 9);
  assert.equal(voiceCall.payload.caption, 'Quick voice reply');

  // 2. Send a Photo reply (auto-detected from JPEG magic bytes) with caption.
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const photoReq = buildMultipart('shot.jpg', 'image/jpeg', jpgBytes, { caption: 'Here is the screenshot' });
  calls.length = 0;
  const pRes = await app.inject({
    method: 'POST',
    url: `/api/chats/${userId}/media?kind=auto&botId=1&groupId=-100601`,
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${photoReq.boundary}`,
    },
    payload: photoReq.payload,
  });
  assert.equal(pRes.statusCode, 200, pRes.body);
  assert.equal(pRes.json().kind, 'photo');
  assert.ok(calls.some((c) => c.method === 'sendPhoto' && c.payload.caption === 'Here is the screenshot' && c.payload.message_thread_id === alphaThreadId));

  // 3. Send a Video reply.
  const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypisom'), Buffer.alloc(16, 3)]);
  const videoReq = buildMultipart('clip.mp4', 'video/mp4', mp4Bytes);
  calls.length = 0;
  const vidRes = await app.inject({
    method: 'POST',
    url: `/api/chats/${userId}/media?kind=auto&botId=1&groupId=-100601`,
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${videoReq.boundary}`,
    },
    payload: videoReq.payload,
  });
  assert.equal(vidRes.statusCode, 200, vidRes.body);
  assert.equal(vidRes.json().kind, 'video');
  assert.ok(calls.some((c) => c.method === 'sendVideo' && c.payload.message_thread_id === alphaThreadId));

  // 4. Send a Document (PDF) attachment.
  const pdfBytes = Buffer.from('%PDF-1.4\n%test\n');
  const docReq = buildMultipart('guide.pdf', 'application/pdf', pdfBytes, { caption: 'Attached PDF' });
  calls.length = 0;
  const dRes = await app.inject({
    method: 'POST',
    url: `/api/chats/${userId}/media?kind=document&botId=1&groupId=-100601`,
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${docReq.boundary}`,
    },
    payload: docReq.payload,
  });
  assert.equal(dRes.statusCode, 200, dRes.body);
  assert.equal(dRes.json().kind, 'document');
  assert.ok(calls.some((c) => c.method === 'sendDocument' && c.payload.caption === 'Attached PDF'));

  // 5. Verify all 4 outgoing media replies appear cleanly in GET /api/chats/:id with proper inline_type.
  const thread = (await request('GET', `/chats/${userId}?botId=1&groupId=-100601`)).body;
  const kinds = new Set(thread.messages.map((m: any) => m.kind));
  assert.ok(kinds.has('voice'));
  assert.ok(kinds.has('photo'));
  assert.ok(kinds.has('video'));
  assert.ok(kinds.has('document'));
  const voiceMsg = thread.messages.find((m: any) => m.kind === 'voice' && m.text === 'Quick voice reply');
  assert.equal(voiceMsg?.inline_type, 'audio/ogg');
  const docMsg = thread.messages.find((m: any) => m.kind === 'document' && m.text === 'Attached PDF');
  assert.equal(docMsg?.file_name, 'guide.pdf');

  // 6. RBAC: staff2 (not assigned to Group Beta -100602) gets 403 when trying to send media to Group Beta thread.
  const staff2Chats = (await request('GET', '/chats?search=MultiGroupUser', undefined, staff2Cookie)).body;
  const staff2RefId = staff2Chats.items[0].telegram_id;
  const forbidden = await app.inject({
    method: 'POST',
    url: `/api/chats/${staff2RefId}/media?kind=document&botId=1&groupId=-100602`,
    headers: {
      cookie: staff2Cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${docReq.boundary}`,
    },
    payload: docReq.payload,
  });
  assert.equal(forbidden.statusCode, 403);
});

test('voice changer: auto-varies voice across groups in broadcasts, caches per-variant file_id in schedules, and previews effects', async () => {
  // 1. Unit verify variant resolution: 10 groups in 'auto' mode all get distinct variant keys & filter graphs!
  const variants = Array.from({ length: 10 }, (_, idx) =>
    resolveVoiceVariant('auto', { groupChatId: -100800 - idx, variantIndex: idx }),
  );
  assert.equal(new Set(variants.map((v) => v.variantKey)).size, 10, 'every group must get a unique variantKey');
  assert.equal(new Set(variants.map((v) => v.filterGraph)).size, 10, 'every group must get a distinct filterGraph');
  assert.ok(variants.every((v) => v.filterGraph && v.filterGraph.includes('asetrate=')));

  // Every manual preset (except original) produces a valid filterGraph.
  for (const eff of VOICE_EFFECTS) {
    const r = resolveVoiceVariant(eff, { groupChatId: -100999 });
    if (eff === 'original') assert.equal(r.filterGraph, null);
    else assert.ok(r.filterGraph && r.filterGraph.includes('atempo='), `preset ${eff} must have filterGraph`);
  }

  // 2. Upload a fresh voice note and test preview endpoint GET /api/voices/:id?effect=deep & ?effect=auto&sample=2.
  const oggBytes = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24, 0), Buffer.from('OpusHead'), Buffer.alloc(24, 5)]);
  const boundary = '----VoiceChangerBoundary55';
  const multipartBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="vc.ogg"\r\nContent-Type: audio/ogg\r\n\r\n`,
    ),
    oggBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const up = await app.inject({
    method: 'POST',
    url: '/api/voices?duration=11',
    headers: {
      cookie,
      'x-requested-with': 'admin',
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: multipartBody,
  });
  assert.equal(up.statusCode, 200);
  const voiceId: number = up.json().id;

  const previewDeep = await app.inject({ method: 'GET', url: `/api/voices/${voiceId}?effect=deep`, headers: { cookie } });
  assert.equal(previewDeep.statusCode, 200);
  const previewAuto = await app.inject({
    method: 'GET',
    url: `/api/voices/${voiceId}?effect=auto&sample=2`,
    headers: { cookie },
  });
  assert.equal(previewAuto.statusCode, 200);

  // 3. Broadcast to TWO groups (-100601, -100602) with voiceEffect = 'auto':
  //    BOTH groups must upload freshly (NOT reuse Group 1's Telegram file_id!) and store two separate variant rows!
  calls.length = 0;
  const bcRes = await request('POST', '/broadcasts', {
    title: 'Multi-group Voice Changed Broadcast',
    groupIds: [-100601, -100602],
    voiceId,
    voiceEffect: 'auto',
    body: '',
  });
  assert.equal(bcRes.status, 200, JSON.stringify(bcRes.body));
  assert.equal(bcRes.body.voice_effect, 'auto');
  assert.equal(bcRes.body.sent_count, 2);

  const bcVoiceCalls = calls.filter((c) => c.method === 'sendVoice');
  assert.equal(bcVoiceCalls.length, 2);
  // Both calls MUST upload InputFile objects (not cached string file_id), proving each group got its own unique voice variant!
  assert.notEqual(typeof bcVoiceCalls[0].payload.voice, 'string', 'Group 1 must upload its own voice variant');
  assert.notEqual(typeof bcVoiceCalls[1].payload.voice, 'string', 'Group 2 must NOT reuse Group 1 file_id in auto mode');

  const cachedRows = await db.query<{ variant_key: string }>(
    'SELECT variant_key FROM voice_bot_files WHERE voice_id = $1 AND bot_id = 1 ORDER BY variant_key',
    [voiceId],
  );
  assert.equal(cachedRows.length, 2, 'must cache two distinct variant keys (one per group)');
  assert.notEqual(cachedRows[0].variant_key, cachedRows[1].variant_key);

  // 4. Schedule voice note with voiceEffect = 'deep' for GROUP (-100123) and confirm voice_effect is saved & delivered.
  calls.length = 0;
  const schedRes = await request('POST', '/schedules', {
    chatId: GROUP.id,
    voiceId,
    voiceEffect: 'deep',
    customText: '',
    scheduledAt: new Date(Date.now() - 5000).toISOString(),
    repeatMode: 'once',
  });
  assert.equal(schedRes.status, 200, JSON.stringify(schedRes.body));
  assert.equal(schedRes.body.voice_effect, 'deep');
  await scheduler.drain();
  assert.ok(calls.some((c) => c.method === 'sendVoice' && c.payload.chat_id === 88551));
  const deepCached = await db.one<{ variant_key: string }>(
    `SELECT variant_key FROM voice_bot_files WHERE voice_id = $1 AND bot_id = 1 AND variant_key = 'deep'`,
    [voiceId],
  );
  assert.equal(deepCached?.variant_key, 'deep');
});

test('personal Telegram menu: unlocks for Admin when Telegram User ID is set, Super Admin configures API keys, and RBAC isolates access', async () => {
  // 1. Initially MTProto API credentials are not configured; non-Super-Admin gets 403 trying to set them.
  const beforeCfg = (await request('GET', '/telegram-client/app-config')).body;
  assert.equal(beforeCfg.configured, false);
  assert.equal(
    (await request('PUT', '/telegram-client/app-config', { apiId: 123456, apiHash: 'a'.repeat(32) }, staff2Cookie)).status,
    403,
  );

  // Super Admin sets API ID & API Hash -> stored encrypted, never returned in GET.
  const saveCfg = await request('PUT', '/telegram-client/app-config', {
    apiId: 24681012,
    apiHash: '0123456789abcdef0123456789abcdef',
  });
  assert.equal(saveCfg.status, 200, JSON.stringify(saveCfg.body));
  assert.equal(saveCfg.body.configured, true);
  assert.equal(saveCfg.body.apiId, 24681012);

  const afterCfg = (await request('GET', '/telegram-client/app-config')).body;
  assert.equal(afterCfg.configured, true);
  assert.equal(afterCfg.apiId, 24681012);
  assert.equal('apiHash' in afterCfg, false, 'apiHash must never be exposed by GET /app-config');

  // Verify apiHash is actually encrypted in app_settings (not plaintext).
  const rawHash = await db.one<{ value: string }>(`SELECT value FROM app_settings WHERE key = 'tg_api_hash'`);
  assert.ok(rawHash?.value.startsWith('v1:'), 'apiHash must be AES-256-GCM encrypted in DB');

  // 2. Find staff2 and verify hasTelegramMenu is false when neither telegram_id nor telegram_username is set.
  const usersList = (await request('GET', '/users')).body;
  const staff2 = usersList.find((u: any) => u.username === 'staff2');
  assert.equal((await request('PATCH', `/users/${staff2.id}`, { telegramId: null, telegramUsername: null })).status, 200);

  const meBefore = (await request('GET', '/auth/me', undefined, staff2Cookie)).body;
  assert.equal(meBefore.hasTelegramMenu, false);
  assert.equal((await request('GET', '/telegram-client/accounts', undefined, staff2Cookie)).status, 403);

  // 3. Super Admin sets staff2's Telegram User ID -> hasTelegramMenu flips to true immediately!
  assert.equal((await request('PATCH', `/users/${staff2.id}`, { telegramId: 55112233 })).status, 200);
  const meAfter = (await request('GET', '/auth/me', undefined, staff2Cookie)).body;
  assert.equal(meAfter.hasTelegramMenu, true);
  assert.equal(meAfter.telegramId, 55112233);

  // 4. staff2 can list their own Telegram account status, but gets 403 trying to access Super Admin (#1)'s dialogs!
  const ownAccts = await request('GET', '/telegram-client/accounts', undefined, staff2Cookie);
  assert.equal(ownAccts.status, 200);
  assert.equal(ownAccts.body.appConfigured, true);
  assert.equal(ownAccts.body.accounts.length, 1);
  assert.equal(ownAccts.body.accounts[0].adminId, staff2.id);
  assert.equal(ownAccts.body.accounts[0].assignedTelegramId, 55112233);

  assert.equal((await request('GET', '/telegram-client/dialogs?adminId=1', undefined, staff2Cookie)).status, 403);

  // 5. Super Admin sees staff2 in /telegram-client/accounts for monitoring.
  const superAccts = (await request('GET', '/telegram-client/accounts')).body;
  assert.ok(superAccts.accounts.some((a: any) => a.adminId === staff2.id));

  // 6. Portal-Only Mode validation, DB archive media streaming, and RBAC:
  // Groups/channels (-100...) are now supported (pass peer validation and hit 409 because staff2 has no connected session in tests),
  // while official Telegram service notifications (777000) remain protected and rejected with 400.
  assert.equal(
    (await request('PUT', '/telegram-client/chats/-100999888/portal-only', { adminId: staff2.id, enabled: true })).status,
    409,
  );
  assert.equal(
    (await request('PUT', '/telegram-client/chats/777000/portal-only', { adminId: staff2.id, enabled: true })).status,
    400,
  );

  // Seed archived Portal-Only private chat + group with media bytes for staff2 and verify direct DB media streaming + RBAC!
  await db.query(
    `INSERT INTO admin_telegram_portal_chats (admin_id, peer_id, access_hash, peer_type, title, username, portal_only, last_message_text, last_message_out, last_message_at, unread_count)
     VALUES ($1, '888111222', '999888777666', 'user', 'J', 'Asmaaa8569', true, 'Secret portal-only note', false, now(), 1),
            ($1, '-100777666', '111222333444', 'group', 'VIP Group', null, true, 'Group portal-only update', false, now(), 2)`,
    [staff2.id],
  );
  const sampleMedia = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  await db.query(
    `INSERT INTO admin_telegram_messages (admin_id, peer_id, tg_message_id, is_out, sender_name, text, kind, has_media, inline_type, file_name, mime_type, file_size, media_data, sent_at)
     VALUES ($1, '888111222', 42, false, 'J', 'Secret portal-only note', 'photo', true, 'image/jpeg', 'photo-42.jpg', 'image/jpeg', $2, $3, now()),
            ($1, '-100777666', 77, false, 'Member A', 'Group portal-only update', 'photo', true, 'image/jpeg', 'group-77.jpg', 'image/jpeg', $2, $3, now())`,
    [staff2.id, sampleMedia.length, sampleMedia],
  );

  const archivedMediaRes = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/888111222/media/42?adminId=${staff2.id}`,
    headers: { cookie: staff2Cookie },
  });
  assert.equal(archivedMediaRes.statusCode, 200);
  assert.equal(archivedMediaRes.headers['content-type'], 'image/jpeg');
  assert.equal(archivedMediaRes.rawPayload.length, sampleMedia.length);

  const archivedGroupMediaRes = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/-100777666/media/77?adminId=${staff2.id}`,
    headers: { cookie: staff2Cookie },
  });
  assert.equal(archivedGroupMediaRes.statusCode, 200);
  assert.equal(archivedGroupMediaRes.headers['content-type'], 'image/jpeg');
  assert.equal(archivedGroupMediaRes.rawPayload.length, sampleMedia.length);

  // Super Admin can also view staff2's archived Portal-Only media, while staff2 cannot view admin #1's.
  const superMediaRes = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/888111222/media/42?adminId=${staff2.id}`,
    headers: { cookie },
  });
  assert.equal(superMediaRes.statusCode, 200);
  const crossForbidden = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/888111222/media/42?adminId=1`,
    headers: { cookie: staff2Cookie },
  });
  assert.equal(crossForbidden.statusCode, 403);

  // 7. Manager isolation: ONLY Super Admin (all admins) & the Admin themselves can see Telegram — NEVER a Manager!
  const mgrCreate = await request('POST', '/users', {
    username: 'tg_blocked_mgr',
    password: 'password123',
    role: 'manager',
    telegramId: 77665544,
  });
  assert.equal(mgrCreate.status, 200, JSON.stringify(mgrCreate.body));
  const mgrToken = await createSession(db, mgrCreate.body.id, 1);
  const mgrCookie = `session=${mgrToken}`;

  const mgrMe = (await request('GET', '/auth/me', undefined, mgrCookie)).body;
  assert.equal(mgrMe.hasTelegramMenu, false, 'Manager must never see the Telegram menu even with telegram_id set');
  assert.equal((await request('GET', '/telegram-client/app-config', undefined, mgrCookie)).status, 403);
  assert.equal((await request('GET', '/telegram-client/accounts', undefined, mgrCookie)).status, 403);
  assert.equal((await request('GET', `/telegram-client/dialogs?adminId=${staff2.id}`, undefined, mgrCookie)).status, 403);
  assert.equal((await request('POST', '/telegram-client/disconnect', { adminId: staff2.id }, mgrCookie)).status, 403);
  const mgrMediaRes = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/888111222/media/42?adminId=${staff2.id}`,
    headers: { cookie: mgrCookie },
  });
  assert.equal(mgrMediaRes.statusCode, 403);

  // Manager is never listed in Super Admin's /telegram-client/accounts either.
  const superAcctsWithMgr = (await request('GET', '/telegram-client/accounts')).body;
  assert.equal(
    superAcctsWithMgr.accounts.some((a: any) => a.username === 'tg_blocked_mgr'),
    false,
    'Manager accounts should not appear in Telegram account switcher',
  );

  // 7b. Super Admin-controlled Manager Telegram visibility:
  // Manager cannot self-assign telegramAdminIds.
  assert.equal(
    (await request('PATCH', `/users/${mgrCreate.body.id}`, { telegramAdminIds: [staff2.id] }, mgrCookie)).status,
    403,
  );
  // Super Admin grants tg_blocked_mgr view access ONLY to staff2's Telegram account.
  const grantMgr = await request('PATCH', `/users/${mgrCreate.body.id}`, { telegramAdminIds: [staff2.id] });
  assert.equal(grantMgr.status, 200, JSON.stringify(grantMgr.body));
  assert.deepEqual(grantMgr.body.telegram_admin_ids, [staff2.id]);

  // Manager now sees Telegram menu & ONLY staff2 in /telegram-client/accounts.
  const mgrMeGranted = (await request('GET', '/auth/me', undefined, mgrCookie)).body;
  assert.equal(mgrMeGranted.hasTelegramMenu, true);
  assert.equal((await request('GET', '/telegram-client/app-config', undefined, mgrCookie)).status, 200);
  const mgrAccts = await request('GET', '/telegram-client/accounts', undefined, mgrCookie);
  assert.equal(mgrAccts.status, 200);
  assert.equal(mgrAccts.body.accounts.length, 1);
  assert.equal(mgrAccts.body.accounts[0].adminId, staff2.id);

  // Manager can view assigned staff2's archived Portal-Only media, but gets 403 for unassigned accounts (#1) and cannot disconnect/toggle stealth.
  const mgrAllowedMedia = await app.inject({
    method: 'GET',
    url: `/api/telegram-client/chats/888111222/media/42?adminId=${staff2.id}`,
    headers: { cookie: mgrCookie },
  });
  assert.equal(mgrAllowedMedia.statusCode, 200);
  assert.equal((await request('GET', '/telegram-client/dialogs?adminId=1', undefined, mgrCookie)).status, 403);
  assert.equal((await request('POST', '/telegram-client/disconnect', { adminId: staff2.id }, mgrCookie)).status, 403);
  assert.equal(
    (await request('PUT', '/telegram-client/portal-only', { adminId: staff2.id, enabled: true }, mgrCookie)).status,
    403,
  );

  // Super Admin revokes access -> Manager immediately loses Telegram menu & access again.
  assert.equal((await request('PATCH', `/users/${mgrCreate.body.id}`, { telegramAdminIds: [] })).status, 200);
  assert.equal((await request('GET', '/auth/me', undefined, mgrCookie)).body.hasTelegramMenu, false);
  assert.equal((await request('GET', '/telegram-client/accounts', undefined, mgrCookie)).status, 403);

  // 8. Telegram Logout: Admin can log out their own Telegram (never someone else's), and Super Admin can log out ANY Admin's Telegram!
  await db.query(
    `INSERT INTO admin_telegram_sessions (admin_id, session_enc, tg_user_id, tg_username, tg_first_name, status)
     VALUES ($1, '', 55112233, 'staff2_tg', 'Staff2', 'connected')
     ON CONFLICT (admin_id) DO UPDATE SET status = 'connected', tg_username = 'staff2_tg'`,
    [staff2.id],
  );
  assert.equal((await request('GET', '/telegram-client/accounts', undefined, staff2Cookie)).body.accounts[0].connected, true);

  // staff2 cannot log out Super Admin (#1).
  assert.equal((await request('POST', '/telegram-client/disconnect', { adminId: 1 }, staff2Cookie)).status, 403);

  // staff2 logs out their own Telegram cleanly.
  const selfLogout = await request('POST', '/telegram-client/disconnect', { adminId: staff2.id }, staff2Cookie);
  assert.equal(selfLogout.status, 200);
  assert.equal(selfLogout.body.ok, true);
  assert.equal((await request('GET', '/telegram-client/accounts', undefined, staff2Cookie)).body.accounts[0].connected, false);

  // Re-seed staff2's connected session and verify Super Admin can log out staff2's Telegram!
  await db.query(
    `INSERT INTO admin_telegram_sessions (admin_id, session_enc, tg_user_id, tg_username, tg_first_name, status)
     VALUES ($1, '', 55112233, 'staff2_tg', 'Staff2', 'connected')
     ON CONFLICT (admin_id) DO UPDATE SET status = 'connected', tg_username = 'staff2_tg'`,
    [staff2.id],
  );
  assert.equal(
    (await request('GET', '/telegram-client/accounts')).body.accounts.find((a: any) => a.adminId === staff2.id)?.connected,
    true,
  );
  const superLogout = await request('POST', '/telegram-client/disconnect', { adminId: staff2.id });
  assert.equal(superLogout.status, 200);
  assert.equal(superLogout.body.ok, true);
  assert.equal(
    (await request('GET', '/telegram-client/accounts')).body.accounts.find((a: any) => a.adminId === staff2.id)?.connected,
    false,
  );

  // Audit logs: Super Admin sees telegram.disconnected, Manager sees ZERO telegram-category audit logs!
  const superAudit = (await request('GET', '/audit-logs?category=telegram')).body;
  assert.ok(superAudit.items.some((it: any) => it.action === 'telegram.disconnected'));
  const mgrAudit = (await request('GET', '/audit-logs?category=telegram', undefined, mgrCookie)).body;
  assert.equal(mgrAudit.items.length, 0, 'Manager must not see telegram audit logs');
});

test('sessions expire after absolute lifetime or idle timeout, and background polls do not extend idle time', async () => {
  const login1 = await request('POST', '/auth/login', { username: 'admin', password: 'password123' }, '');
  assert.equal(login1.status, 200);
  const rawSetCookie = String(login1.res.headers['set-cookie']);
  assert.equal(/Max-Age=/i.test(rawSetCookie), false, 'login cookie must be a browser session cookie without multi-day Max-Age');
  const sCookie1 = rawSetCookie.split(';')[0];

  // Re-login with an existing cookie revokes the previous session.
  const login2 = await request('POST', '/auth/login', { username: 'admin', password: 'password123' }, sCookie1);
  assert.equal(login2.status, 200);
  const sCookie2 = String(login2.res.headers['set-cookie']).split(';')[0];
  assert.equal((await request('GET', '/auth/me', undefined, sCookie1)).status, 401);
  assert.equal((await request('GET', '/auth/me', undefined, sCookie2)).status, 200);

  // Backdate last_seen_at by 10 minutes: a background poll must NOT refresh last_seen_at.
  await db.query(`UPDATE sessions SET last_seen_at = now() - interval '10 minutes'`);
  const beforePoll = await db.one<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions ORDER BY created_at DESC LIMIT 1');
  const bgRes = await app.inject({
    method: 'GET',
    url: '/api/groups',
    headers: { cookie: sCookie2, 'x-background-poll': '1' },
  });
  assert.equal(bgRes.statusCode, 200);
  const afterBgPoll = await db.one<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions ORDER BY created_at DESC LIMIT 1');
  assert.equal(afterBgPoll!.last_seen_at.getTime(), beforePoll!.last_seen_at.getTime());

  // A real user request DOES refresh last_seen_at.
  assert.equal((await request('GET', '/groups', undefined, sCookie2)).status, 200);
  const afterRealReq = await db.one<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions ORDER BY created_at DESC LIMIT 1');
  assert.ok(afterRealReq!.last_seen_at.getTime() > beforePoll!.last_seen_at.getTime());

  // Idle beyond SESSION_IDLE_MINUTES -> 401.
  await db.query(`UPDATE sessions SET last_seen_at = now() - interval '3 hours'`);
  assert.equal((await request('GET', '/auth/me', undefined, sCookie2)).status, 401);

  // Absolute expiry beyond SESSION_HOURS -> 401 even if last_seen_at is fresh.
  await db.query(`UPDATE sessions SET last_seen_at = now(), expires_at = now() - interval '1 minute'`);
  assert.equal((await request('GET', '/auth/me', undefined, sCookie2)).status, 401);
});

test('multi-bot migration: ensureDefaultBot migrates legacy single-bot rows to Bot #1 cleanly', async () => {
  const legacyDb = await openDb();
  try {
    await legacyDb.query(`INSERT INTO groups (chat_id, title, type, bot_status) VALUES (-100444, 'Legacy Group', 'supergroup', 'administrator')`);
    await legacyDb.query(`INSERT INTO members (telegram_id, first_name, reachability) VALUES (444, 'LegacyUser', 'reachable')`);
    await legacyDb.query(
      `INSERT INTO chat_messages (telegram_id, direction, source, kind, text) VALUES (444, 'in', 'user', 'text', 'Old chat')`,
    );

    const legacyCfg = loadConfig({ BOT_TOKEN: '777:LEGACY_TOKEN', ADMIN_PASSWORD: 'secretpassword123' });
    const mgr = createBotManager(legacyDb, legacyCfg);
    await mgr.ensureDefaultBot();

    const botsList = await legacyDb.query<{ id: number }>('SELECT id FROM bots WHERE deleted_at IS NULL');
    assert.equal(botsList.length, 1);
    const bot1Id = botsList[0].id;
    const grp = await legacyDb.one<{ bot_id: number }>('SELECT bot_id FROM groups WHERE chat_id = -100444');
    const msg = await legacyDb.one<{ bot_id: number }>('SELECT bot_id FROM chat_messages WHERE telegram_id = 444');
    const mb = await legacyDb.one<{ reachability: string }>('SELECT reachability FROM member_bots WHERE bot_id = $1 AND telegram_id = 444', [bot1Id]);
    assert.equal(grp?.bot_id, bot1Id);
    assert.equal(msg?.bot_id, bot1Id);
    assert.equal(mb?.reachability, 'reachable');
  } finally {
    await legacyDb.close();
  }
});

test('inbox message actions: edit, unsend/delete, and forward to groups & users (plus personal Telegram RBAC)', async () => {
  // Test #44 expires existing sessions, so issue fresh cookies for this test.
  const freshSuperCookie = `session=${await createSession(db, 1, 1)}`;
  const staff2Row = await db.one<{ id: number }>(`SELECT id FROM admins WHERE username = 'staff2' AND deleted_at IS NULL`);
  const freshStaff2Cookie = `session=${await createSession(db, staff2Row!.id, 1)}`;

  // Ensure test member 50001 and an approved group exist on Bot #1
  await db.query(
    `INSERT INTO groups (chat_id, bot_id, title, type, bot_status, is_approved)
     VALUES (-100999111, 1, 'Forward Target Group', 'supergroup', 'administrator', true)
     ON CONFLICT (chat_id) DO UPDATE SET is_approved = true, deleted_at = NULL`,
  );
  await db.query(
    `INSERT INTO members (telegram_id, first_name, reachability)
     VALUES (50001, 'CustomerOne', 'reachable'), (50002, 'CustomerTwo', 'reachable')
     ON CONFLICT (telegram_id) DO UPDATE SET reachability = 'reachable', deleted_at = NULL`,
  );
  await db.query(
    `INSERT INTO member_bots (bot_id, telegram_id, reachability)
     VALUES (1, 50001, 'reachable'), (1, 50002, 'reachable')
     ON CONFLICT (bot_id, telegram_id) DO UPDATE SET reachability = 'reachable'`,
  );

  // Send a reply to 50001 so we have an outgoing message with a tg_message_id
  const replyRes = await request('POST', '/chats/50001/messages', { text: 'Original hello', botId: 1 }, freshSuperCookie);
  assert.equal(replyRes.status, 200, JSON.stringify(replyRes.body));
  const outRow = await db.one<{ id: number; tg_message_id: number; text: string }>(
    `SELECT id, tg_message_id, text FROM chat_messages WHERE telegram_id = 50001 AND direction = 'out' ORDER BY id DESC LIMIT 1`,
  );
  assert.ok(outRow && outRow.tg_message_id);

  // 1. Edit the outgoing message -> updates Telegram + DB
  calls.length = 0;
  const editRes = await request(
    'PATCH',
    `/chats/50001/messages/${outRow.id}`,
    { text: 'Edited hello!', botId: 1 },
    freshSuperCookie,
  );
  assert.equal(editRes.status, 200, JSON.stringify(editRes.body));
  assert.ok(calls.some((c) => c.method === 'editMessageText' && c.payload.text === 'Edited hello!'));
  const editedRow = await db.one<{ text: string; original_text: string | null; edited_at: Date | null }>(
    'SELECT text, original_text, edited_at FROM chat_messages WHERE id = $1',
    [outRow.id],
  );
  assert.equal(editedRow?.text, 'Edited hello!');
  assert.equal(editedRow?.original_text, 'Original hello');
  assert.ok(editedRow?.edited_at);

  // 2. Forward the message to both a group (-100999111) and another user (50002)
  calls.length = 0;
  const fwdRes = await request(
    'POST',
    `/chats/50001/messages/${outRow.id}/forward`,
    { botId: 1, targetGroupIds: [-100999111], targetMemberIds: [50002] },
    freshSuperCookie,
  );
  assert.equal(fwdRes.status, 200, JSON.stringify(fwdRes.body));
  assert.equal(fwdRes.body.forwardedCount, 2);
  assert.equal(calls.filter((c) => c.method === 'forwardMessage').length, 2);

  // Forward with dropAuthor uses copyMessage
  calls.length = 0;
  const copyRes = await request(
    'POST',
    `/chats/50001/messages/${outRow.id}/forward`,
    { botId: 1, targetGroupIds: [-100999111], dropAuthor: true },
    freshSuperCookie,
  );
  assert.equal(copyRes.status, 200, JSON.stringify(copyRes.body));
  assert.equal(calls.filter((c) => c.method === 'copyMessage').length, 1);

  // 3. Unsend / Delete the outgoing message -> calls deleteMessage + soft-deletes in DB
  calls.length = 0;
  const delRes = await request('DELETE', `/chats/50001/messages/${outRow.id}?botId=1`, undefined, freshSuperCookie);
  assert.equal(delRes.status, 200, JSON.stringify(delRes.body));
  assert.ok(calls.some((c) => c.method === 'deleteMessage'));
  const deletedRow = await db.one<{ deleted_at: Date | null }>('SELECT deleted_at FROM chat_messages WHERE id = $1', [
    outRow.id,
  ]);
  assert.ok(deletedRow?.deleted_at);

  // 4. Personal Telegram edit/delete/forward enforce RBAC (staff2 cannot act on admin #1)
  assert.equal(
    (await request('PATCH', '/telegram-client/chats/888111222/messages/42', { adminId: 1, text: 'hi' }, freshStaff2Cookie)).status,
    403,
  );
  assert.equal(
    (await request('DELETE', '/telegram-client/chats/888111222/messages/42?adminId=1', undefined, freshStaff2Cookie)).status,
    403,
  );
  assert.equal(
    (
      await request(
        'POST',
        '/telegram-client/chats/888111222/messages/42/forward',
        { adminId: 1, targetPeerIds: ['888111222'] },
        freshStaff2Cookie,
      )
    ).status,
    403,
  );

  // 5. Self-hosted WebRTC call signaling lifecycle (create -> guest join -> offer/answer/ICE -> end)
  const createCall = await request('POST', '/calls', { mode: 'video', peerTitle: 'CustomerOne' }, freshSuperCookie);
  assert.equal(createCall.status, 200, JSON.stringify(createCall.body));
  const { roomId } = createCall.body;
  assert.ok(roomId && createCall.body.shareUrl.includes(`/call/${roomId}`));

  // Public guest can fetch room info & join without login cookie
  const infoRes = await request('GET', `/calls/${roomId}`, undefined, '');
  assert.equal(infoRes.status, 200);
  assert.equal(infoRes.body.mode, 'video');
  assert.equal((await request('POST', `/calls/${roomId}/signal`, { role: 'guest', type: 'join' }, '')).status, 200);
  const hostPoll1 = await request('GET', `/calls/${roomId}/poll?role=host&since=0`, undefined, '');
  assert.equal(hostPoll1.body.guestJoined, true);

  assert.equal(
    (await request('POST', `/calls/${roomId}/signal`, { role: 'host', type: 'offer', payload: { sdp: 'v=0' } }, '')).status,
    200,
  );
  const guestPoll = await request('GET', `/calls/${roomId}/poll?role=guest&since=0`, undefined, '');
  assert.deepEqual(guestPoll.body.offer, { sdp: 'v=0' });

  assert.equal((await request('POST', `/calls/${roomId}/signal`, { role: 'host', type: 'end' }, '')).status, 200);
  const afterEnd = await request('GET', `/calls/${roomId}/poll?role=guest&since=0`, undefined, '');
  assert.equal(afterEnd.body.ended, true);
});

test('multi-group scheduling: creates schedules for multiple groups at once, aggregates audience, and enforces per-group RBAC', async () => {
  const superRow = await db.one<{ id: number }>("SELECT id FROM admins WHERE role = 'super_admin' AND deleted_at IS NULL ORDER BY id ASC LIMIT 1");
  const staffRow = await db.one<{ id: number }>("SELECT id FROM admins WHERE role = 'admin' AND deleted_at IS NULL ORDER BY id ASC LIMIT 1");
  assert.ok(superRow && staffRow);
  const sToken = await createSession(db, superRow.id, 1);
  const aToken = await createSession(db, staffRow.id, 1);
  const sCookie = `session=${sToken}`;
  const aCookie = `session=${aToken}`;

  const approvedGroups = (await request('GET', '/groups', undefined, sCookie)).body.filter((g: any) => g.is_approved);
  assert.ok(approvedGroups.length >= 2, 'Need at least 2 approved groups for multi-group scheduling test');
  const targetIds = [approvedGroups[0].chat_id, approvedGroups[1].chat_id];

  // Audience endpoint supports comma-separated chatIds
  const aud = await request('GET', `/schedules/audience?chatIds=${targetIds.join(',')}`, undefined, sCookie);
  assert.equal(aud.status, 200, JSON.stringify(aud.body));
  assert.equal(typeof aud.body.total, 'number');
  assert.equal(typeof aud.body.reachable, 'number');

  // POST /schedules with chatIds creates one scheduled_messages row per selected group
  const future = new Date(Date.now() + 60 * 60_000).toISOString();
  const multiRes = await request(
    'POST',
    '/schedules',
    {
      chatIds: targetIds,
      templateId: null,
      customText: 'Multi-group scheduled announcement',
      scheduledAt: future,
      repeatMode: 'once',
    },
    sCookie,
  );
  assert.equal(multiRes.status, 200, JSON.stringify(multiRes.body));
  assert.equal(multiRes.body.count, 2);
  assert.deepEqual(
    multiRes.body.items.map((r: any) => r.chat_id).sort((a: number, b: number) => a - b),
    [...targetIds].sort((a: number, b: number) => a - b),
  );

  // Admin cannot include an unassigned group in chatIds (403, nothing created)
  const adminGroups = (await request('GET', '/groups', undefined, aCookie)).body.map((g: any) => g.chat_id);
  const unassigned = approvedGroups.find((g: any) => !adminGroups.includes(g.chat_id));
  if (unassigned) {
    const blocked = await request(
      'POST',
      '/schedules',
      {
        chatIds: [unassigned.chat_id],
        templateId: null,
        customText: 'Should be blocked',
        scheduledAt: future,
        repeatMode: 'once',
      },
      aCookie,
    );
    assert.equal(blocked.status, 403);
  }

  // Concurrent broadcaster.runOne() + broadcaster.kick() must NEVER double-send to any group
  const bcInsert = await db.one<{ id: number }>(
    `INSERT INTO broadcasts (title, body, total_groups, created_by_admin_id)
     VALUES ('Concurrency Check', 'Single delivery only', $1, $2) RETURNING id`,
    [targetIds.length, superRow.id],
  );
  assert.ok(bcInsert);
  for (const cid of targetIds) {
    const gRow = await db.one<{ bot_id: number }>('SELECT bot_id FROM groups WHERE chat_id = $1', [cid]);
    await db.query('INSERT INTO broadcast_deliveries (broadcast_id, chat_id, bot_id) VALUES ($1, $2, $3)', [
      bcInsert.id,
      cid,
      gRow?.bot_id ?? 1,
    ]);
  }
  calls.length = 0;
  const bcRunner = createBroadcaster(db, bots);
  await Promise.all([bcRunner.runOne(bcInsert.id), bcRunner.kick(), bcRunner.runOne(bcInsert.id)]);
  await bcRunner.stop();
  const sentCalls = calls.filter((c) => c.method === 'sendMessage' && c.payload.text === 'Single delivery only');
  assert.equal(sentCalls.length, targetIds.length, 'Each group must receive the broadcast exactly once');
});
