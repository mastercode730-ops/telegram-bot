import { ArrowUpRight, Download, FileText, Forward, MapPin, Paperclip, Pencil, Reply, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import { memo, useState, type ReactNode } from 'react';
import { apiUrl } from '../lib/api';
import type { ChatEntity, ChatMessage as Message } from '../lib/types';
import { cx } from './ui';

const SOURCES: Record<Message['source'], string> = {
  user: '',
  welcome: 'Welcome message',
  start_reply: 'Start follow-up',
  auto: 'Automatic reply',
  test: 'Test message',
  reply: 'Reply',
  scheduled: 'Scheduled broadcast',
};

export const KIND_LABELS: Record<string, string> = {
  photo: '📷 Photo',
  video: '🎬 Video',
  animation: '🎞️ GIF',
  video_note: '⭕ Video message',
  voice: '🎤 Voice message',
  audio: '🎵 Audio',
  document: '📎 File',
  sticker: '💟 Sticker',
  contact: '👤 Contact',
  location: '📍 Location',
  venue: '📍 Place',
  poll: '📊 Poll',
  dice: '🎲 Dice',
  other: 'Message the portal cannot show',
};

const safeLink = (url: string) => (/^(https?:\/\/|tg:\/\/)/i.test(url) ? url : null);

/** Applies Telegram's formatting ranges (offsets are UTF-16, like JavaScript strings). Never uses raw HTML. */
export function RichText({ text, entities }: { text: string; entities: ChatEntity[] }) {
  const cuts = [...new Set([0, text.length, ...entities.flatMap((e) => [e.offset, e.offset + e.length])])]
    .filter((n) => n >= 0 && n <= text.length)
    .sort((a, b) => a - b);
  return (
    <>
      {cuts.slice(0, -1).map((start, i) => {
        const end = cuts[i + 1];
        let node: ReactNode = text.slice(start, end);
        let href: string | null = null;
        for (const e of entities) {
          if (e.offset > start || e.offset + e.length < end) continue;
          const whole = text.slice(e.offset, e.offset + e.length);
          if (e.type === 'bold') node = <b>{node}</b>;
          else if (e.type === 'italic') node = <i>{node}</i>;
          else if (e.type === 'underline') node = <u>{node}</u>;
          else if (e.type === 'strikethrough') node = <s>{node}</s>;
          else if (e.type === 'code' || e.type === 'pre') node = <code className="rounded bg-black/10 px-0.5 font-mono text-[0.9em]">{node}</code>;
          else if (e.type === 'text_link') href = safeLink(e.url ?? '');
          else if (e.type === 'url') href = safeLink(whole) ?? (whole.includes('://') ? null : `https://${whole}`);
        }
        return href ? (
          <a key={start} href={href} target="_blank" rel="noreferrer noopener" title={href} className="underline underline-offset-2">
            {node}
          </a>
        ) : (
          <span key={start}>{node}</span>
        );
      })}
    </>
  );
}

const fileSize = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function FileCard({ m, label }: { m: Message; label?: string }) {
  const title = m.file_name ?? label ?? KIND_LABELS[m.kind] ?? 'File';
  const body = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black/10">
        {m.has_file ? <FileText className="size-5" /> : <Paperclip className="size-5" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block text-xs opacity-75">
          {m.file_size ? fileSize(Number(m.file_size)) : ''}
          {m.too_large ? ' · over 20 MB, so it cannot be opened here' : ''}
        </span>
      </span>
    </>
  );
  const classes = 'flex items-center gap-2.5 rounded-xl bg-black/5 p-2';
  return m.has_file && !m.too_large ? (
    <a href={apiUrl(`/chats/files/${m.id}?download=1`)} download className={cx(classes, 'hover:bg-black/10')}>
      {body}
      <Download className="size-4 shrink-0" />
    </a>
  ) : (
    <div className={classes}>{body}</div>
  );
}

/** Photos load straight away; audio and video load only when the admin asks, to save bandwidth. */
function Media({ m }: { m: Message }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const src = apiUrl(`/chats/files/${m.id}`);
  const type = m.inline_type;
  if (!m.has_file) return null;
  if (!type || m.too_large || broken) return <FileCard m={m} label={broken ? 'Preview unavailable. Download instead' : undefined} />;

  if (type.startsWith('image/')) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block">
        <img
          src={src}
          alt={KIND_LABELS[m.kind]}
          loading="lazy"
          onError={() => setBroken(true)}
          className={cx('rounded-xl object-contain', m.kind === 'sticker' ? 'size-32' : 'max-h-72 min-h-24 w-full min-w-40 bg-black/5')}
        />
      </a>
    );
  }
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="flex w-full min-w-48 items-center gap-2 rounded-xl bg-black/5 px-3 py-2.5 text-left text-sm font-medium hover:bg-black/10">
        ▶ {KIND_LABELS[m.kind]}
        {typeof m.meta.duration === 'number' && <span className="opacity-70">{m.meta.duration}s</span>}
      </button>
    );
  }
  return type.startsWith('audio/') ? (
    <audio src={src} controls autoPlay onError={() => setBroken(true)} className="w-64 max-w-full" />
  ) : (
    <video src={src} controls autoPlay playsInline onError={() => setBroken(true)} className="max-h-72 w-full rounded-xl" />
  );
}

function Extra({ m }: { m: Message }) {
  const { contact, location, venue, poll, dice } = m.meta as Record<string, any>;
  const place = location ?? venue?.location;
  if (m.kind === 'contact' && contact) {
    return (
      <p className="text-sm">
        👤 <b>{[contact.first_name, contact.last_name].filter(Boolean).join(' ')}</b>
        <br />
        {contact.phone_number}
      </p>
    );
  }
  if (place) {
    return (
      <a href={`https://www.google.com/maps?q=${Number(place.latitude)},${Number(place.longitude)}`} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2 text-sm underline">
        <MapPin className="size-4" />
        {venue?.title ?? 'Open location in Google Maps'}
      </a>
    );
  }
  if (m.kind === 'poll' && poll) {
    return (
      <div className="text-sm">
        📊 <b>{poll.question}</b>
        <ul className="mt-1 list-disc pl-5">
          {poll.options?.map((o: any, i: number) => <li key={i}>{o.text}</li>)}
        </ul>
      </div>
    );
  }
  if (m.kind === 'dice' && dice) return <p className="text-sm">{dice.emoji} {dice.value}</p>;
  if (m.kind === 'other') return <p className="text-sm italic opacity-75">{KIND_LABELS.other}. Open Telegram to learn what was sent.</p>;
  if (m.kind === 'sticker' && m.meta.emoji) return <p className="text-xs opacity-75">Sticker {String(m.meta.emoji)}</p>;
  return null;
}

export const ChatBubble = memo(function ChatBubble({
  m,
  quoted,
  animate,
  onEdit,
  onDelete,
  onForward,
}: {
  m: Message;
  quoted?: Message;
  animate: boolean;
  onEdit?: (m: Message) => void;
  onDelete?: (m: Message) => void;
  onForward?: (m: Message) => void;
}) {
  const out = m.direction === 'out';
  const sender = m.source === 'reply' && m.admin_name ? `Reply by ${m.admin_name}` : SOURCES[m.source];
  const hasTgId = m.tg_message_id !== null;
  const canEdit = out && hasTgId && Boolean(onEdit) && ['text', 'photo', 'video', 'audio', 'voice', 'document', 'animation'].includes(m.kind);
  const canDelete = out && hasTgId && Boolean(onDelete);
  const canForward = hasTgId && Boolean(onForward);

  const actions = (canEdit || canDelete || canForward) && (
    <div className="flex shrink-0 items-center gap-0.5 self-end pb-1 opacity-85 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
      {canEdit && (
        <button
          type="button"
          title="Edit message"
          aria-label="Edit message"
          onClick={() => onEdit!(m)}
          className="grid size-7 place-items-center rounded-full border border-line bg-surface text-muted shadow-xs hover:border-accent hover:text-accent"
        >
          <Pencil className="size-3.5" />
        </button>
      )}
      {canForward && (
        <button
          type="button"
          title="Forward message"
          aria-label="Forward message"
          onClick={() => onForward!(m)}
          className="grid size-7 place-items-center rounded-full border border-line bg-surface text-muted shadow-xs hover:border-accent hover:text-accent"
        >
          <Forward className="size-3.5" />
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          title="Unsend / Delete message"
          aria-label="Unsend / Delete message"
          onClick={() => onDelete!(m)}
          className="grid size-7 place-items-center rounded-full border border-line bg-surface text-muted shadow-xs hover:border-rose-500 hover:text-rose-500"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );

  return (
    <motion.li
      initial={animate ? { opacity: 0, y: 12, scale: 0.97 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      className={cx('group flex items-end gap-1.5', out ? 'justify-end' : 'justify-start')}
    >
      {out && actions}
      <div className="flex max-w-[86%] flex-col gap-1.5 sm:max-w-[74%] xl:max-w-[64%]">
        <div
          className={cx(
            'space-y-1.5 rounded-2xl px-4 py-2.5 shadow-sm',
            !out && 'rounded-bl-md border border-line bg-surface',
            out && 'rounded-br-md',
            out && (m.source === 'reply' ? 'bg-linear-to-br from-blue-600 to-indigo-600 text-white' : 'border border-blue-500/20 bg-accent-soft'),
          )}
        >
          {sender && <p className="text-[11px] font-semibold opacity-70">{sender}</p>}
          {m.meta.forwarded === true && <p className="text-[11px] italic opacity-70">Forwarded message</p>}
          {quoted && (
            <p className="flex items-center gap-1.5 truncate border-l-2 border-current/40 pl-2 text-xs opacity-75">
              <Reply className="size-3 shrink-0" />
              <span className="truncate">{quoted.text || KIND_LABELS[quoted.kind]}</span>
            </p>
          )}
          <Media m={m} />
          <Extra m={m} />
          {m.text && (
            <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
              <RichText text={m.text} entities={m.entities} />
            </p>
          )}
          {m.edited_at && m.original_text !== null && (
            <details className="text-xs opacity-75">
              <summary className="cursor-pointer">Edited · show original</summary>
              <p className="mt-1 break-words whitespace-pre-wrap">{m.original_text || '(no text)'}</p>
            </details>
          )}
          <time className="block text-right text-[10px] opacity-60" dateTime={m.created_at}>
            {new Date(m.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
          </time>
        </div>
        {m.buttons.map((b, i) => {
          const href = b.url ? safeLink(b.url) : null;
          return (
            <a key={i} href={href ?? undefined} target="_blank" rel="noreferrer noopener" title={b.url} className="flex items-center justify-center gap-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-muted hover:text-ink">
              <span className="truncate">{b.text}</span>
              <ArrowUpRight className="size-3 shrink-0" />
            </a>
          );
        })}
      </div>
      {!out && actions}
    </motion.li>
  );
});
