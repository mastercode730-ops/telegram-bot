import { ArrowUpRight, Download, FileText, Forward, MapPin, MoreVertical, Paperclip, Pencil, Reply, Trash2 } from 'lucide-react';
import { motion } from 'motion/react';
import { memo, useRef, useState, type ReactNode, type TouchEvent } from 'react';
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
  onReply,
  onEdit,
  onDelete,
  onForward,
}: {
  m: Message;
  quoted?: Message;
  animate: boolean;
  onReply?: (m: Message) => void;
  onEdit?: (m: Message) => void;
  onDelete?: (m: Message) => void;
  onForward?: (m: Message) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [swipeX, setSwipeX] = useState(0);
  const touchStart = useRef<{ x: number; y: number; locked: boolean } | null>(null);
  const out = m.direction === 'out';
  const sender = m.source === 'reply' && m.admin_name ? `Reply by ${m.admin_name}` : SOURCES[m.source];
  const hasTgId = m.tg_message_id !== null;
  const canReply = hasTgId && Boolean(onReply);
  const canEdit = out && hasTgId && Boolean(onEdit) && ['text', 'photo', 'video', 'audio', 'voice', 'document', 'animation'].includes(m.kind);
  const canDelete = out && hasTgId && Boolean(onDelete);
  const canForward = hasTgId && Boolean(onForward);
  const hasActions = canReply || canEdit || canDelete || canForward;

  const handleTouchStart = (e: TouchEvent) => {
    if (!canReply || e.touches.length !== 1) return;
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, locked: false };
  };

  const handleTouchMove = (e: TouchEvent) => {
    const start = touchStart.current;
    if (!start || !canReply || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (!start.locked) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
        touchStart.current = null;
        setSwipeX(0);
        return;
      }
      if (dx > 10) start.locked = true;
    }
    if (start.locked && dx > 0) {
      setSwipeX(Math.min(72, dx * 0.75));
    }
  };

  const handleTouchEnd = () => {
    if (swipeX >= 42 && canReply) {
      onReply!(m);
    }
    touchStart.current = null;
    setSwipeX(0);
  };

  return (
    <motion.li
      initial={animate ? { opacity: 0, y: 12, scale: 0.97 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setMenuOpen(false);
      }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className={cx('relative flex items-end gap-1.5 select-none sm:select-auto', out ? 'justify-end' : 'justify-start')}
    >
      {canReply && swipeX > 8 && (
        <span
          aria-hidden
          style={{ opacity: Math.min(1, swipeX / 42), transform: `scale(${Math.min(1, 0.65 + swipeX / 110)})` }}
          className="pointer-events-none absolute top-1/2 left-1 -translate-y-1/2 grid size-8 place-items-center rounded-full bg-accent text-white shadow-md"
        >
          <Reply className="size-4" />
        </span>
      )}
      <div
        style={swipeX ? { transform: `translateX(${swipeX}px)` } : undefined}
        className={cx(
          'relative flex max-w-[86%] flex-col gap-1.5 sm:max-w-[74%] xl:max-w-[64%]',
          !swipeX && 'transition-transform duration-150',
        )}
      >
        {hasActions && (hovered || menuOpen) && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={cx('absolute bottom-full z-30 pb-1.5', out ? 'right-0' : 'left-0')}
          >
            <div className="flex items-center gap-0.5 rounded-full border border-line bg-surface/98 px-1.5 py-1 shadow-lg backdrop-blur">
              {canReply && (
                <button
                  type="button"
                  title="Reply to message"
                  onClick={() => {
                    setMenuOpen(false);
                    onReply!(m);
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-ink hover:bg-subtle hover:text-accent"
                >
                  <Reply className="size-3" />
                  <span>Reply</span>
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  title="Edit message"
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit!(m);
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-ink hover:bg-subtle hover:text-accent"
                >
                  <Pencil className="size-3" />
                  <span>Edit</span>
                </button>
              )}
              {canForward && (
                <button
                  type="button"
                  title="Forward message"
                  onClick={() => {
                    setMenuOpen(false);
                    onForward!(m);
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-ink hover:bg-subtle hover:text-accent"
                >
                  <Forward className="size-3" />
                  <span>Forward</span>
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  title="Unsend / Delete message"
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete!(m);
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-rose-600 hover:bg-rose-500/12 dark:text-rose-400"
                >
                  <Trash2 className="size-3" />
                  <span>Delete</span>
                </button>
              )}
            </div>
          </div>
        )}
        <div
          onDoubleClick={canReply ? () => onReply!(m) : undefined}
          onContextMenu={
            hasActions
              ? (e) => {
                  e.preventDefault();
                  setMenuOpen((v) => !v);
                }
              : undefined
          }
          className={cx(
            'relative space-y-1.5 rounded-2xl px-4 py-2.5 shadow-sm',
            hasActions && 'pr-7',
            !out && 'rounded-bl-md border border-line bg-surface',
            out && 'rounded-br-md',
            out && (m.source === 'reply' ? 'bg-linear-to-br from-blue-600 to-indigo-600 text-white' : 'border border-blue-500/20 bg-accent-soft'),
          )}
        >
          {hasActions && (
            <button
              type="button"
              aria-label="Message options"
              title="Message options (or right-click)"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              className="absolute top-2 right-1.5 grid size-5 place-items-center rounded-full opacity-45 transition-opacity hover:bg-black/10 hover:opacity-100"
            >
              <MoreVertical className="size-3.5" />
            </button>
          )}
          {sender && <p className="text-[11px] font-semibold opacity-70">{sender}</p>}
          {m.meta.forwarded === true && <p className="text-[11px] italic opacity-70">Forwarded message</p>}
          {quoted && (
            <div className={cx('flex items-center gap-1.5 rounded-lg border-l-[3px] px-2.5 py-1.5 text-xs', out && m.source === 'reply' ? 'border-white/75 bg-white/15 text-white/95' : 'border-accent bg-accent/10 text-ink/85')}>
              <Reply className="size-3 shrink-0 opacity-75" />
              <span className="min-w-0 truncate">{quoted.text || KIND_LABELS[quoted.kind]}</span>
            </div>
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
    </motion.li>
  );
});
