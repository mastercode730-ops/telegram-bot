export type Reachability = 'reachable' | 'not_started' | 'blocked';

export type Role = 'super_admin' | 'manager' | 'admin';

export type Permission =
  | 'templates:read'
  | 'templates:write'
  | 'templates:delete'
  | 'chat:access'
  | 'requests:approve'
  | 'requests:decline'
  | 'data:read'
  | 'groups:manage'
  | 'groups:template'
  | 'groups:delete'
  | 'members:delete'
  | 'schedules:read'
  | 'schedules:write'
  | 'schedules:delete'
  | 'broadcasts:read'
  | 'broadcasts:write'
  | 'broadcasts:delete'
  | 'bots:manage'
  | 'users:manage'
  | 'audit:read'
  | 'settings:manage';

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
  maxGroups: number;
  canViewMemberDetails: boolean;
  canScheduleMessages: boolean;
  canBroadcastGroups: boolean;
  canManageGroupTemplates: boolean;
  telegramId?: number | null;
  telegramUsername?: string | null;
  hasTelegramMenu?: boolean;
  permissions: Permission[];
}

export interface AdminAccount {
  id: number;
  username: string;
  role: Role;
  max_groups: number;
  can_view_member_details: boolean;
  can_schedule_messages: boolean;
  can_broadcast_groups: boolean;
  can_manage_group_templates: boolean;
  telegram_id?: number | null;
  telegram_username?: string | null;
  group_ids: number[];
  template_ids: number[];
  telegram_admin_ids?: number[];
  bots?: { id: number; name: string; username: string | null }[];
  created_at: string;
}

export interface BotAccount {
  id: number;
  name: string;
  tg_bot_id?: number | null;
  username: string | null;
  first_name: string | null;
  mode?: 'polling' | 'webhook';
  is_active: boolean;
  owner_admin_id?: number | null;
  owner_username?: string | null;
  owner_telegram_username?: string | null;
  token_hint?: string;
  connected: boolean;
  error?: string | null;
  group_count?: number;
  chat_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface Status {
  connected: boolean;
  bot: { id: number; username: string; name: string } | null;
  botsSummary?: { total: number; active: number; online: number };
  mode?: 'polling' | 'webhook';
  error: string | null;
  database?: string;
  privacyText?: string;
}

export interface Group {
  chat_id: number;
  bot_id: number | null;
  bot_name?: string | null;
  bot_username?: string | null;
  title: string;
  type: string;
  username: string | null;
  bot_status: string;
  can_invite_users: boolean;
  template_id: number | null;
  template_name: string | null;
  template_active: boolean | null;
  auto_send: boolean;
  auto_approve: boolean;
  invite_link: string | null;
  description?: string;
  pinned_message_id?: number | null;
  pinned_text?: string;
  pinned_button_text?: string;
  pinned_button_url?: string;
  pinned_updated_at?: string | null;
  is_approved: boolean;
  joined_count: number;
  pending_count: number;
  assigned_admins?: { id: number; username: string }[];
}

export interface Button_ {
  text: string;
  url: string;
}

export interface Template {
  id: number;
  name: string;
  body: string;
  image_id: number | null;
  voice_id?: number | null;
  voice_effect?: VoiceEffect | null;
  voice_duration_sec?: number | null;
  buttons: Button_[];
  start_button_enabled: boolean;
  start_button_text: string;
  start_reply: string;
  verify_enabled?: boolean;
  verify_prompt?: string;
  verify_wrong_text?: string;
  verify_emojis?: string[];
  verify_approve_join?: boolean;
  is_active: boolean;
  updated_at: string;
  group_count: number;
  sent_count: number;
  created_by_username?: string | null;
}

export interface Membership {
  id: number;
  chatId: number;
  groupTitle: string;
  status: string;
  source: string;
  requestedAt: string | null;
  joinedAt: string | null;
  leftAt: string | null;
  inviteLink: string | null;
  inviteLinkName: string | null;
}

export interface Member {
  telegram_id: number;
  first_name: string;
  last_name: string | null;
  username: string | null;
  language_code: string | null;
  is_premium: boolean | null;
  bio: string | null;
  phone: string | null;
  reachability: Reachability;
  started_at: string | null;
  first_seen_at: string;
  memberships: Membership[];
}

export interface Log {
  id: number;
  bot_id?: number | null;
  bot_name?: string | null;
  bot_username?: string | null;
  telegram_id: number;
  first_name?: string;
  last_name?: string | null;
  username?: string | null;
  group_title: string | null;
  template_name: string | null;
  kind: 'welcome' | 'start_reply' | 'test' | 'scheduled';
  status: 'sent' | 'failed' | 'skipped';
  detail: string | null;
  created_at: string;
}

export type MemberDetail = Member & { logs: Log[] };

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DayPoint {
  day: string;
  requests: number;
  sent: number;
  failed: number;
}

export interface Dashboard {
  totals: Record<
    | 'members'
    | 'reachable'
    | 'requests'
    | 'pending'
    | 'joined'
    | 'sent'
    | 'failed'
    | 'groups'
    | 'groups_with_template'
    | 'templates',
    number
  >;
  series: DayPoint[];
  recent: {
    id: number;
    status: string;
    updated_at: string;
    telegram_id: number;
    first_name: string;
    last_name: string | null;
    username: string | null;
    group_title: string;
  }[];
}

export interface ChatEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}

export interface ChatMessage {
  id: number;
  direction: 'in' | 'out';
  source: 'user' | 'welcome' | 'start_reply' | 'auto' | 'test' | 'reply' | 'scheduled';
  tg_message_id: number | null;
  kind: string;
  text: string;
  entities: ChatEntity[];
  file_name: string | null;
  mime_type: string | null;
  file_size: number | null;
  meta: Record<string, unknown>;
  buttons: { text: string; url?: string }[];
  reply_to_tg_id: number | null;
  admin_name: string | null;
  original_text: string | null;
  edited_at: string | null;
  read_at: string | null;
  created_at: string;
  has_file: boolean;
  inline_type: string | null;
  too_large: boolean;
}

export interface ChatList {
  items: {
    bot_id: number;
    bot_name: string | null;
    bot_username: string | null;
    group_chat_id?: number | null;
    group_title?: string | null;
    telegram_id: number;
    first_name: string;
    last_name: string | null;
    username: string | null;
    reachability: Reachability;
    unread: number;
    last_direction: 'in' | 'out';
    last_kind: string;
    last_text: string;
    last_at: string;
  }[];
  total: number;
}

export interface ChatThread {
  bot: { id: number; name: string; username: string | null } | null;
  group?: { chat_id: number; title: string } | null;
  member: Pick<Member, 'telegram_id' | 'first_name' | 'last_name' | 'username' | 'reachability'>;
  messages: ChatMessage[];
  total: number;
}

export type VoiceEffect =
  | 'original'
  | 'auto'
  | 'deep'
  | 'bass'
  | 'warm'
  | 'crisp'
  | 'high'
  | 'bright'
  | 'radio'
  | 'robot';

export interface ScheduledMessage {
  id: number;
  bot_id?: number | null;
  bot_name?: string | null;
  bot_username?: string | null;
  chat_id: number;
  group_title: string;
  template_id: number | null;
  template_name: string | null;
  custom_text: string;
  voice_id?: number | null;
  voice_effect?: VoiceEffect | null;
  voice_duration_sec?: number | null;
  scheduled_at: string;
  repeat_mode: 'once' | 'daily';
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  error: string | null;
  created_by_username: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export type AuditCategory = 'auth' | 'bots' | 'groups' | 'templates' | 'members' | 'chats' | 'schedules' | 'broadcasts' | 'users' | 'telegram';

export interface TelegramAccountStatus {
  adminId: number;
  username: string;
  role: Role;
  assignedTelegramId: number | null;
  assignedTelegramUsername: string | null;
  connected: boolean;
  autoPortalOnly?: boolean;
  status: 'connected' | 'disconnected' | 'not_linked';
  tgUserId: number | null;
  tgUsername: string | null;
  tgFirstName: string | null;
  tgLastName: string | null;
  tgPhone: string | null;
  lastError: string | null;
  connectedAt: string | null;
}

export interface TgDialogItem {
  peerId: string;
  type: 'user' | 'group' | 'channel';
  title: string;
  username: string | null;
  unreadCount: number;
  isPinned: boolean;
  portalOnly?: boolean;
  lastMessageText: string;
  lastMessageOut: boolean;
  lastMessageDate: string | null;
}

export interface TgMessageItem {
  id: number;
  out: boolean;
  date: string;
  senderName: string | null;
  text: string;
  kind: 'text' | 'photo' | 'video' | 'voice' | 'audio' | 'document' | 'sticker' | 'other';
  hasMedia: boolean;
  inlineType: string | null;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  duration: number | null;
  replyToId: number | null;
  edited: boolean;
}

export interface BroadcastDelivery {
  id: number;
  chat_id: number;
  group_title: string;
  bot_id: number | null;
  bot_username: string | null;
  bot_name: string | null;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  tg_message_id: number | null;
  detail: string | null;
  sent_at: string | null;
}

export interface Broadcast {
  id: number;
  title: string;
  template_id: number | null;
  template_name: string | null;
  body: string;
  image_id: number | null;
  voice_id?: number | null;
  voice_effect?: VoiceEffect | null;
  voice_duration_sec?: number | null;
  buttons: Button_[];
  disable_notification: boolean;
  pin_message: boolean;
  scheduled_at: string | null;
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  total_groups: number;
  sent_count: number;
  failed_count: number;
  created_by_username: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  deliveries: BroadcastDelivery[];
}

export interface AuditLog {
  id: number;
  actor_id: number | null;
  actor_username: string;
  actor_role: Role | 'anonymous';
  action: string;
  category: AuditCategory;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  summary: string;
  meta: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface AuditLogPage extends Page<AuditLog> {
  actors: { username: string; role: string }[];
}
