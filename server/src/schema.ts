/** Idempotent schema, applied on every start. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS admins (
  id serial PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'admin',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Upgrade existing pre-RBAC databases: promote existing accounts to super_admin,
-- then enforce non-null default 'admin' and valid role values.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS role text;
UPDATE admins SET role = 'super_admin' WHERE role IS NULL;
ALTER TABLE admins ALTER COLUMN role SET DEFAULT 'admin';
ALTER TABLE admins ALTER COLUMN role SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admins_role_check') THEN
    ALTER TABLE admins ADD CONSTRAINT admins_role_check CHECK (role IN ('super_admin', 'admin'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  admin_id integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS images (
  id serial PRIMARY KEY,
  filename text NOT NULL,
  mime text NOT NULL,
  data bytea NOT NULL,
  telegram_file_id text,
  file_id_bot bigint,
  created_at timestamptz NOT NULL DEFAULT now()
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
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS groups (
  chat_id bigint PRIMARY KEY,
  title text NOT NULL,
  type text NOT NULL DEFAULT 'supergroup',
  username text,
  bot_status text NOT NULL DEFAULT 'unknown',
  can_invite_users boolean NOT NULL DEFAULT false,
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  auto_send boolean NOT NULL DEFAULT true,
  auto_approve boolean NOT NULL DEFAULT false,
  invite_link text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS members (
  telegram_id bigint PRIMARY KEY,
  first_name text NOT NULL DEFAULT '',
  last_name text,
  username text,
  language_code text,
  is_premium boolean,
  bio text,
  phone text,
  reachability text NOT NULL DEFAULT 'not_started',
  started_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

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
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, telegram_id)
);

CREATE TABLE IF NOT EXISTS join_jobs (
  id serial PRIMARY KEY,
  update_id bigint NOT NULL UNIQUE,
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

CREATE TABLE IF NOT EXISTS message_logs (
  id serial PRIMARY KEY,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
  chat_id bigint REFERENCES groups(chat_id) ON UPDATE CASCADE ON DELETE SET NULL,
  template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  template_name text,
  kind text NOT NULL,
  status text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_updates (
  update_id bigint PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id serial PRIMARY KEY,
  telegram_id bigint NOT NULL REFERENCES members(telegram_id) ON DELETE CASCADE,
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
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (telegram_id, tg_message_id)
);

CREATE INDEX IF NOT EXISTS chat_member_idx ON chat_messages (telegram_id, id DESC);
CREATE INDEX IF NOT EXISTS chat_unread_idx ON chat_messages (telegram_id) WHERE direction = 'in' AND read_at IS NULL;
CREATE INDEX IF NOT EXISTS memberships_member_idx ON memberships (telegram_id);
CREATE INDEX IF NOT EXISTS join_jobs_queue_idx ON join_jobs (state, next_run_at);
CREATE INDEX IF NOT EXISTS logs_created_idx ON message_logs (created_at DESC);
`;
