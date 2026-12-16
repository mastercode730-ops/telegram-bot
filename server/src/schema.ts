/** Idempotent schema, applied on every start. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS admins (
  id serial PRIMARY KEY,
  username text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'admin',
  max_groups integer NOT NULL DEFAULT 1,
  can_view_member_details boolean NOT NULL DEFAULT false,
  can_schedule_messages boolean NOT NULL DEFAULT true,
  can_broadcast_groups boolean NOT NULL DEFAULT false,
  can_manage_group_templates boolean NOT NULL DEFAULT false,
  telegram_id bigint,
  telegram_username text,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Upgrade existing pre-RBAC databases: promote existing accounts to super_admin,
-- then enforce non-null default 'admin' and valid role values.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS role text;
UPDATE admins SET role = 'super_admin' WHERE role IS NULL;
ALTER TABLE admins ALTER COLUMN role SET DEFAULT 'admin';
ALTER TABLE admins ALTER COLUMN role SET NOT NULL;
ALTER TABLE admins DROP CONSTRAINT IF EXISTS admins_role_check;
ALTER TABLE admins ADD CONSTRAINT admins_role_check CHECK (role IN ('super_admin', 'manager', 'admin'));

-- Per-admin group limit (defaults to 1), privacy & scheduling toggles, and soft-delete support.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS max_groups integer;
UPDATE admins SET max_groups = 1 WHERE max_groups IS NULL;
ALTER TABLE admins ALTER COLUMN max_groups SET DEFAULT 1;
ALTER TABLE admins ALTER COLUMN max_groups SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admins_max_groups_check') THEN
    ALTER TABLE admins ADD CONSTRAINT admins_max_groups_check CHECK (max_groups >= 0);
  END IF;
END $$;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS can_view_member_details boolean;
UPDATE admins SET can_view_member_details = (role = 'super_admin') WHERE can_view_member_details IS NULL;
ALTER TABLE admins ALTER COLUMN can_view_member_details SET DEFAULT false;
ALTER TABLE admins ALTER COLUMN can_view_member_details SET NOT NULL;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS can_schedule_messages boolean;
UPDATE admins SET can_schedule_messages = true WHERE can_schedule_messages IS NULL;
ALTER TABLE admins ALTER COLUMN can_schedule_messages SET DEFAULT true;
ALTER TABLE admins ALTER COLUMN can_schedule_messages SET NOT NULL;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS can_broadcast_groups boolean;
UPDATE admins SET can_broadcast_groups = (role = 'super_admin') WHERE can_broadcast_groups IS NULL;
ALTER TABLE admins ALTER COLUMN can_broadcast_groups SET DEFAULT false;
ALTER TABLE admins ALTER COLUMN can_broadcast_groups SET NOT NULL;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS can_manage_group_templates boolean;
UPDATE admins SET can_manage_group_templates = (role = 'super_admin') WHERE can_manage_group_templates IS NULL;
ALTER TABLE admins ALTER COLUMN can_manage_group_templates SET DEFAULT false;
ALTER TABLE admins ALTER COLUMN can_manage_group_templates SET NOT NULL;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS telegram_id bigint;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS telegram_username text;

ALTER TABLE admins ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;

-- Replace full UNIQUE(username) with a partial unique index on active accounts so soft-deleted
-- admin records remain preserved in the database without blocking future usernames.
ALTER TABLE admins DROP CONSTRAINT IF EXISTS admins_username_key;
CREATE UNIQUE INDEX IF NOT EXISTS admins_username_active_idx ON admins (lower(username)) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS bots (
  id serial PRIMARY KEY,
  name text NOT NULL,
  token_enc text NOT NULL,
  tg_bot_id bigint,
  username text,
  first_name text,
  mode text NOT NULL DEFAULT 'polling' CHECK (mode IN ('polling', 'webhook')),
  webhook_secret text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  owner_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bots ADD COLUMN IF NOT EXISTS owner_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bots_tg_bot_id_active_idx ON bots (tg_bot_id) WHERE deleted_at IS NULL AND tg_bot_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS images (
  id serial PRIMARY KEY,
  filename text NOT NULL,
  mime text NOT NULL,
  data bytea NOT NULL,
  telegram_file_id text,
  file_id_bot bigint,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE images ADD COLUMN IF NOT EXISTS created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE images ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS image_bot_files (
  image_id integer NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  bot_id integer NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  telegram_file_id text NOT NULL,
  PRIMARY KEY (image_id, bot_id)
);

CREATE TABLE IF NOT EXISTS templates (
  id serial PRIMARY KEY,
  name text NOT NULL,
  body text NOT NULL,
  image_id integer REFERENCES images(id) ON DELETE SET NULL,
  buttons jsonb NOT NULL DEFAULT '[]',
  start_button_enabled boolean NOT NULL DEFAULT false,
  start_button_text text NOT NULL DEFAULT '',
  start_reply text NOT NULL DEFAULT '',
  verify_enabled boolean NOT NULL DEFAULT false,
  verify_prompt text NOT NULL DEFAULT 'Aap human hain ya bot? Kripya is emoji ko select karein: {emoji}',
  verify_wrong_text text NOT NULL DEFAULT '❌ Galat emoji! Dobara try karein.',
  verify_emojis jsonb NOT NULL DEFAULT '["🍎","🍉","🥭","🍍","🍌","🥥","🥝","🥑","🍇","🍓","🍊","🍒"]'::jsonb,
  verify_approve_join boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE templates ADD COLUMN IF NOT EXISTS created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS verify_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS verify_prompt text NOT NULL DEFAULT 'Aap human hain ya bot? Kripya is emoji ko select karein: {emoji}';
ALTER TABLE templates ADD COLUMN IF NOT EXISTS verify_wrong_text text NOT NULL DEFAULT '❌ Galat emoji! Dobara try karein.';
ALTER TABLE templates ADD COLUMN IF NOT EXISTS verify_emojis jsonb NOT NULL DEFAULT '["🍎","🍉","🥭","🍍","🍌","🥥","🥝","🥑","🍇","🍓","🍊","🍒"]'::jsonb;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS verify_approve_join boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS groups (
  chat_id bigint PRIMARY KEY,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  title text NOT NULL,
  type text NOT NULL DEFAULT 'supergroup',
  username text,
  bot_status text NOT NULL DEFAULT 'unknown',
  can_invite_users boolean NOT NULL DEFAULT false,
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  auto_send boolean NOT NULL DEFAULT true,
  auto_approve boolean NOT NULL DEFAULT false,
  invite_link text,
  description text NOT NULL DEFAULT '',
  pinned_message_id bigint,
  pinned_text text NOT NULL DEFAULT '',
  pinned_button_text text NOT NULL DEFAULT '',
  pinned_button_url text NOT NULL DEFAULT '',
  pinned_updated_at timestamptz,
  is_approved boolean NOT NULL DEFAULT false,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE groups ADD COLUMN IF NOT EXISTS bot_id integer REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS pinned_message_id bigint;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS pinned_text text NOT NULL DEFAULT '';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS pinned_button_text text NOT NULL DEFAULT '';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS pinned_button_url text NOT NULL DEFAULT '';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS pinned_updated_at timestamptz;
-- Existing groups in an upgraded database are marked approved; brand-new Telegram-discovered groups default to false.
ALTER TABLE groups ADD COLUMN IF NOT EXISTS is_approved boolean;
UPDATE groups SET is_approved = true WHERE is_approved IS NULL;
ALTER TABLE groups ALTER COLUMN is_approved SET DEFAULT false;
ALTER TABLE groups ALTER COLUMN is_approved SET NOT NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS admin_groups (
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (admin_id, chat_id)
);

CREATE TABLE IF NOT EXISTS admin_templates (
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  template_id integer NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (admin_id, template_id)
);

CREATE TABLE IF NOT EXISTS members (
  telegram_id bigint PRIMARY KEY,
  ref_id serial,
  first_name text NOT NULL DEFAULT '',
  last_name text,
  username text,
  language_code text,
  is_premium boolean,
  bio text,
  phone text,
  reachability text NOT NULL DEFAULT 'not_started',
  started_at timestamptz,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE members ADD COLUMN IF NOT EXISTS ref_id serial;
CREATE UNIQUE INDEX IF NOT EXISTS members_ref_id_idx ON members (ref_id);
ALTER TABLE members ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE members ADD COLUMN IF NOT EXISTS deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS member_bots (
  bot_id integer NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  reachability text NOT NULL DEFAULT 'not_started',
  started_at timestamptz,
  active_group_chat_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, telegram_id)
);
ALTER TABLE member_bots ADD COLUMN IF NOT EXISTS active_group_chat_id bigint;

CREATE TABLE IF NOT EXISTS chat_group_topics (
  bot_id integer NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  group_chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  tg_thread_id integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, telegram_id, group_chat_id)
);
CREATE INDEX IF NOT EXISTS chat_group_topics_thread_idx
  ON chat_group_topics (bot_id, telegram_id, tg_thread_id)
  WHERE tg_thread_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS memberships (
  id serial PRIMARY KEY,
  chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  status text NOT NULL,
  source text NOT NULL,
  requested_at timestamptz,
  joined_at timestamptz,
  left_at timestamptz,
  invite_link text,
  invite_link_name text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, telegram_id)
);
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS join_jobs (
  id serial PRIMARY KEY,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  update_id bigint NOT NULL,
  chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  user_chat_id bigint NOT NULL,
  requested_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'queued',
  welcome_status text NOT NULL DEFAULT 'pending',
  approval_status text NOT NULL DEFAULT 'pending',
  photo_sent boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE join_jobs ADD COLUMN IF NOT EXISTS bot_id integer REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE join_jobs DROP CONSTRAINT IF EXISTS join_jobs_update_id_key;
DROP INDEX IF EXISTS join_jobs_bot_update_idx;
CREATE UNIQUE INDEX IF NOT EXISTS join_jobs_bot_update_idx ON join_jobs (bot_id, update_id);

CREATE TABLE IF NOT EXISTS message_logs (
  id serial PRIMARY KEY,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  chat_id bigint REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE SET NULL,
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  template_name text,
  kind text NOT NULL,
  status text NOT NULL,
  detail text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS bot_id integer REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS telegram_updates (
  bot_id integer NOT NULL DEFAULT 0,
  update_id bigint NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, update_id)
);
-- Upgrade legacy telegram_updates table that only had (update_id PRIMARY KEY).
ALTER TABLE telegram_updates ADD COLUMN IF NOT EXISTS bot_id integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'telegram_updates' AND c.contype = 'p' AND array_length(c.conkey, 1) = 1
  ) THEN
    ALTER TABLE telegram_updates DROP CONSTRAINT telegram_updates_pkey;
    ALTER TABLE telegram_updates ADD PRIMARY KEY (bot_id, update_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS chat_messages (
  id serial PRIMARY KEY,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  group_chat_id bigint,
  tg_thread_id integer,
  direction text NOT NULL,
  source text NOT NULL,
  tg_message_id bigint,
  kind text NOT NULL,
  text text NOT NULL DEFAULT '',
  entities jsonb NOT NULL DEFAULT '[]',
  file_id text,
  file_name text,
  mime_type text,
  file_size bigint,
  meta jsonb NOT NULL DEFAULT '{}',
  buttons jsonb NOT NULL DEFAULT '[]',
  reply_to_tg_id bigint,
  admin_name text,
  original_text text,
  edited_at timestamptz,
  read_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS bot_id integer REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS group_chat_id bigint;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS tg_thread_id integer;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_telegram_id_tg_message_id_key;
DROP INDEX IF EXISTS chat_messages_bot_user_msg_idx;
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_bot_user_msg_idx ON chat_messages (bot_id, telegram_id, tg_message_id);
CREATE INDEX IF NOT EXISTS chat_messages_group_idx ON chat_messages (bot_id, telegram_id, group_chat_id, id DESC);

CREATE TABLE IF NOT EXISTS scheduled_messages (
  id serial PRIMARY KEY,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  custom_text text NOT NULL DEFAULT '',
  voice_id integer,
  voice_effect text NOT NULL DEFAULT 'original',
  scheduled_at timestamptz NOT NULL,
  repeat_mode text NOT NULL DEFAULT 'once' CHECK (repeat_mode IN ('once', 'daily')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'cancelled', 'failed')),
  total_recipients integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  error text,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  started_at timestamptz,
  completed_at timestamptz,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS bot_id integer REFERENCES bots(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS scheduled_deliveries (
  schedule_id integer NOT NULL REFERENCES scheduled_messages(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  status text NOT NULL,
  detail text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, telegram_id)
);

CREATE INDEX IF NOT EXISTS chat_member_idx ON chat_messages (telegram_id, id DESC);
CREATE INDEX IF NOT EXISTS chat_bot_member_idx ON chat_messages (bot_id, telegram_id, id DESC);
CREATE INDEX IF NOT EXISTS chat_unread_idx ON chat_messages (telegram_id) WHERE direction = 'in' AND read_at IS NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS memberships_member_idx ON memberships (telegram_id);
CREATE INDEX IF NOT EXISTS join_jobs_queue_idx ON join_jobs (state, next_run_at);
CREATE INDEX IF NOT EXISTS logs_created_idx ON message_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_groups_chat_idx ON admin_groups (chat_id);
CREATE INDEX IF NOT EXISTS admin_templates_template_idx ON admin_templates (template_id);
CREATE INDEX IF NOT EXISTS schedules_due_idx ON scheduled_messages (status, scheduled_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS groups_bot_idx ON groups (bot_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS audit_logs (
  id serial PRIMARY KEY,
  actor_id integer REFERENCES admins(id) ON DELETE SET NULL,
  actor_username text NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  category text NOT NULL,
  target_type text,
  target_id text,
  target_label text,
  summary text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_category_idx ON audit_logs (category, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx ON audit_logs (action, created_at DESC);

CREATE TABLE IF NOT EXISTS verification_challenges (
  id serial PRIMARY KEY,
  bot_id integer NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  template_id integer NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  group_id bigint,
  group_title text NOT NULL DEFAULT '',
  target_emoji text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  message_id bigint,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verify_challenges_lookup_idx ON verification_challenges (bot_id, telegram_id, status, id DESC);

CREATE TABLE IF NOT EXISTS voices (
  id serial PRIMARY KEY,
  filename text NOT NULL,
  mime text NOT NULL,
  duration_sec integer,
  data bytea NOT NULL,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS voice_bot_files (
  voice_id integer NOT NULL REFERENCES voices(id) ON DELETE CASCADE,
  bot_id integer NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  variant_key text NOT NULL DEFAULT 'original',
  telegram_file_id text NOT NULL,
  PRIMARY KEY (voice_id, bot_id, variant_key)
);
ALTER TABLE voice_bot_files ADD COLUMN IF NOT EXISTS variant_key text NOT NULL DEFAULT 'original';
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'voice_bot_files' AND c.contype = 'p' AND array_length(c.conkey, 1) = 2
  ) THEN
    ALTER TABLE voice_bot_files DROP CONSTRAINT voice_bot_files_pkey;
    ALTER TABLE voice_bot_files ADD PRIMARY KEY (voice_id, bot_id, variant_key);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS broadcasts (
  id serial PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  body text NOT NULL DEFAULT '',
  image_id integer REFERENCES images(id) ON DELETE SET NULL,
  voice_id integer REFERENCES voices(id) ON DELETE SET NULL,
  voice_effect text NOT NULL DEFAULT 'original',
  buttons jsonb NOT NULL DEFAULT '[]'::jsonb,
  disable_notification boolean NOT NULL DEFAULT false,
  pin_message boolean NOT NULL DEFAULT false,
  scheduled_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'cancelled', 'failed')),
  total_groups integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  created_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  started_at timestamptz,
  completed_at timestamptz,
  deleted_at timestamptz,
  deleted_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS voice_id integer REFERENCES voices(id) ON DELETE SET NULL;
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS voice_effect text NOT NULL DEFAULT 'original';
ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS voice_id integer REFERENCES voices(id) ON DELETE SET NULL;
ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS voice_effect text NOT NULL DEFAULT 'original';

CREATE TABLE IF NOT EXISTS broadcast_deliveries (
  id serial PRIMARY KEY,
  broadcast_id integer NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE CASCADE,
  bot_id integer REFERENCES bots(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  tg_message_id bigint,
  detail text,
  sent_at timestamptz,
  UNIQUE (broadcast_id, chat_id)
);
CREATE INDEX IF NOT EXISTS broadcasts_due_idx ON broadcasts (status, scheduled_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS broadcast_deliveries_bc_idx ON broadcast_deliveries (broadcast_id, id);

CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_by_admin_id integer REFERENCES admins(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_telegram_sessions (
  admin_id integer PRIMARY KEY REFERENCES admins(id) ON DELETE CASCADE,
  session_enc text NOT NULL,
  tg_user_id bigint,
  tg_username text,
  tg_first_name text,
  tg_last_name text,
  tg_phone text,
  auto_portal_only boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'connected',
  last_error text,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin_telegram_sessions ADD COLUMN IF NOT EXISTS auto_portal_only boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS admin_telegram_portal_chats (
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  access_hash text,
  peer_type text NOT NULL DEFAULT 'user',
  title text NOT NULL DEFAULT 'Chat',
  username text,
  portal_only boolean NOT NULL DEFAULT true,
  last_message_text text NOT NULL DEFAULT '',
  last_message_out boolean NOT NULL DEFAULT false,
  last_message_at timestamptz,
  unread_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (admin_id, peer_id)
);

CREATE TABLE IF NOT EXISTS admin_telegram_messages (
  id serial PRIMARY KEY,
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  peer_id text NOT NULL,
  tg_message_id integer NOT NULL,
  is_out boolean NOT NULL DEFAULT false,
  sender_name text,
  text text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'text',
  has_media boolean NOT NULL DEFAULT false,
  inline_type text,
  file_name text,
  mime_type text,
  file_size bigint,
  duration integer,
  reply_to_id integer,
  edited boolean NOT NULL DEFAULT false,
  media_data bytea,
  sent_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (admin_id, peer_id, tg_message_id)
);
CREATE INDEX IF NOT EXISTS admin_tg_msgs_lookup_idx ON admin_telegram_messages (admin_id, peer_id, tg_message_id DESC);

CREATE TABLE IF NOT EXISTS manager_telegram_admins (
  manager_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (manager_id, admin_id)
);
CREATE INDEX IF NOT EXISTS manager_telegram_admins_admin_idx ON manager_telegram_admins (admin_id);
`;
