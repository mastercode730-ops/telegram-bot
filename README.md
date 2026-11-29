# Telegram Welcome Bot + Admin Portal

When someone asks to join your Telegram group, the bot saves their details, sends your welcome message
(image, text and buttons) privately, and then approves them. You manage everything in a web portal.

## What Telegram allows

- The private welcome works through **join requests**. The bot may message the requester for up to
  **5 minutes**, while the request is pending.
- People who are added directly, or who join without a request, are tracked but cannot be relied on to receive a private message.
- Later messages need the person to press **Start** or send the bot a message.
- The Bot API cannot list existing group members, and does not give phone numbers or emails.

## Inbox

The **Inbox** page shows each private chat between a person and the bot: their messages (text, photos,
files, voice, video, stickers, contacts, locations and more), their edits with the original text, and the
bot's welcome, follow-up, automatic and test messages. Admins can send text replies to **Reachable** people.

- Only messages received or sent after this feature is installed are saved.
- Telegram does not tell bots when someone deletes a message, so it stays in the Inbox.
- Files are not copied to your database. They are fetched from Telegram when opened (up to 20 MB), so
  database backups do not include them.
- Group messages are not shown. Sending files from the portal is not supported yet.
- Chats are personal data. Update `PRIVACY_TEXT` if you override it, and decide how long to keep them.
  **Delete member data** also deletes that person's saved chat.

## Quick start

Needs Node.js 20.19 or newer.

```bash
npm install
npm run setup      # creates .env with a random admin password
npm run dev        # API on :4000, portal on http://localhost:5173
```

Sign in as `admin` with the `ADMIN_PASSWORD` from `.env`.

## Connect Telegram (Multi-Bot Platform)

1. In Telegram, open **@BotFather**, send `/newbot`, and copy the bot token.
2. Add your first bot either via `BOT_TOKEN=...` in `.env` (auto-migrated into the database on startup) or live inside the portal on the **Bots** page (Super Admin only) — no server restart required!
3. You can connect and manage **multiple Telegram bots** simultaneously from **Bots** (verify tokens live, encrypt at rest with AES-256-GCM, pause/resume, rotate tokens, restart, or soft-remove).
4. Add a bot to a group as an admin with **Invite users via link** permission, then approve or connect the group on **Groups** (choosing which bot owns it).
5. Create a template using the rich-text editor (bold, italic, underline, strikethrough, spoiler, blockquote, inline code, code block, clickable links, emoji picker, and live preview), then assign it to your group.
6. In Telegram, turn on **Approve new members**, or use **Create join link** in the portal.

## Test with a real account (do this before going live)

- [ ] From a second account, request to join. The welcome arrives and the person is approved.
- [ ] The person appears on the Members page with status Joined.
- [ ] Tap the Start button on Android, iPhone and desktop. The member turns **Reachable** only if the bot receives `/start`.
- [ ] The follow-up reply arrives.
- [ ] Block the bot, then check that the member shows **Blocked**.
- [ ] Turn automatic approval off and use Approve / Decline on the Members page.

## Production

```bash
npm run build
npm start          # serves the API and the portal on one port
```

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` (makes the login cookie HTTPS-only) |
| `DATABASE_URL` | A PostgreSQL URL, such as Neon. Tables are created on start. |
| `BOT_MODE` | `webhook` (or keep `polling`) |
| `PUBLIC_URL` | Your HTTPS address (webhook mode) |
| `WEBHOOK_SECRET` | Random string, created by `npm run setup` |
| `TRUST_PROXY` | `true` behind a hosting provider's proxy |

A `Dockerfile` is included. Pass the settings as environment variables. If you use the built-in
database in Docker, mount a volume at `/app/data`.

Rules:

- Run **exactly one instance**. The join queue and rate limiter assume a single server.
- Keep it running all the time. A sleeping free-tier server can miss the 5-minute window.
- Use a separate bot for development. Running one token in two places makes them conflict.
- With the built-in database, never run two processes on the same `DATA_DIR`.
- Back up the database. Images are stored in it too.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development servers with auto-reload |
| `npm test` | Backend tests against a fake Telegram and an in-memory database |
| `npm run typecheck` | Type checks |
| `npm run build` / `npm start` | Production build and run |

## Project layout

```
server/src/
  index.ts      starts everything
  runtime.ts    connects to Telegram (polling or webhook)
  updates.ts    handles Telegram events
  worker.ts     join queue: send welcome, then approve (survives restarts)
  chat.ts       saves the private conversation shown in the Inbox
  telegram.ts   sending, retries, rate limit
  routes/       admin REST API
  schema.ts     database tables
web/src/
  pages/        Login, Dashboard, Inbox, Groups, Templates, Members, Logs, Settings
  components/   shared interface pieces, chart, message preview
```

## Roles & permissions (RBAC)

- **Super Admin (Owner)**: Full control over everything—connects/pauses/restarts/rotates/removes Telegram bots (**Bots**), approves or leaves Telegram groups, configures group settings, assigns groups & templates, sets per-Admin group limits (`max_groups`), controls per-Admin **Show user personal details** and **Allow message scheduling** switches, manages portal accounts (**Users & Roles**), and accesses system settings.
- **Admin (Client)**: Strictly restricted to Super-Admin-granted access:
  1. **Groups (read-only)**: Can only view groups approved and assigned by a Super Admin (up to `max_groups`, default `1`). Cannot add, configure, or remove groups.
  2. **Template Management**: Can add new templates and edit templates assigned to them or created by them (cannot delete templates).
  3. **Chat (Inbox)**: Can view and reply to private chats for members of their assigned groups. When **Show user personal details** is off (default), Telegram User IDs, `@username`, bio, phone, profile drawer, and CSV export are stripped/blocked on both API and UI.
  4. **Request Management**: Can view and approve incoming join requests for their assigned groups (cannot decline requests).
  5. **Scheduled Broadcasts**: Can schedule one-time or daily group broadcasts (templates or custom messages) to reachable members of their assigned groups when enabled by Super Admin.

## Soft deletion (DB preservation)

All portal removal/delete actions (removing templates, groups, members, scheduled messages, or portal user accounts) perform **soft deletes** (`deleted_at` + `deleted_by_admin_id`): items disappear from the portal while every record stays safely preserved in PostgreSQL.

## Known limits

- Member counts include only people the bot has seen since it was added.
- If the server stops between sending a message and recording it, that message can be sent twice.
  A network error during sending can also cause this when the send is retried.

## Privacy

You are storing personal data. Tell people what you collect (`PRIVACY_TEXT`, shown by `/privacy`),
delete it on request (Members → person → **Delete member data**), and check the law that applies to
you, such as India's DPDP Act or the GDPR.
