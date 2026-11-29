import {
  Bold,
  Code,
  EyeOff,
  FileCode2,
  Italic,
  Link2,
  Quote,
  RemoveFormatting,
  Smile,
  Strikethrough,
  Underline,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cx } from './ui';

const PLACEHOLDERS = ['first_name', 'last_name', 'full_name', 'username', 'group_name'];

const INLINE_FORMATS = [
  { key: 'b', icon: Bold, label: 'Bold (Ctrl+B)', open: '<b>', close: '</b>' },
  { key: 'i', icon: Italic, label: 'Italic (Ctrl+I)', open: '<i>', close: '</i>' },
  { key: 'u', icon: Underline, label: 'Underline (Ctrl+U)', open: '<u>', close: '</u>' },
  { key: 's', icon: Strikethrough, label: 'Strikethrough (Ctrl+Shift+X)', open: '<s>', close: '</s>' },
  { key: 'tg-spoiler', icon: EyeOff, label: 'Spoiler', open: '<tg-spoiler>', close: '</tg-spoiler>' },
  { key: 'blockquote', icon: Quote, label: 'Blockquote', open: '<blockquote>', close: '</blockquote>' },
  { key: 'code', icon: Code, label: 'Inline code', open: '<code>', close: '</code>' },
  { key: 'pre', icon: FileCode2, label: 'Code block', open: '<pre>', close: '</pre>' },
] as const;

const EMOJI_GROUPS: { label: string; items: string[] }[] = [
  { label: 'Popular', items: ['👋', '🔥', '⚡', '💎', '🎉', '✨', '❤️', '🙏', '✅', '🚀', '🎁', '💯'] },
  { label: 'Sports & Alerts', items: ['🏏', '⚽', '🎾', '🎮', '🏆', '🥇', '📣', '🔔', '⏰', '📌', '💥', '🌟'] },
  { label: 'Contact & Links', items: ['📲', '☎️', '💬', '📩', '🔗', '👉', '👇', '☑️', '🔒', '🛡️', '💰', '🎯'] },
];

const SUPPORTED_TAG = /<\/?(?:b|i|u|s|code|pre|blockquote|tg-spoiler)>|<a href="(?:https?:\/\/|tg:\/\/)[^"<>\s]+">|<\/a>/g;

export function MessageInput({
  value,
  onChange,
  label,
  rows = 8,
  placeholder,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  rows?: number;
  placeholder?: string;
  required?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkErr, setLinkErr] = useState('');
  const [linkRange, setLinkRange] = useState<[number, number]>([0, 0]);
  const [emojiOpen, setEmojiOpen] = useState(false);

  useEffect(() => {
    if (!emojiOpen && !linkOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
        setLinkOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [emojiOpen, linkOpen]);

  function focusRange(start: number, end: number) {
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, end);
    });
  }

  function applyWrap(open: string, close: string) {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const selected = value.slice(a, b);

    // Smart toggle: if selection itself starts with open and ends with close, unwrap it.
    if (selected.startsWith(open) && selected.endsWith(close) && selected.length >= open.length + close.length) {
      const inner = selected.slice(open.length, selected.length - close.length);
      onChange(value.slice(0, a) + inner + value.slice(b));
      focusRange(a, a + inner.length);
      return;
    }

    // Smart toggle: if selection is immediately surrounded by open...close, unwrap it.
    const before = value.slice(0, a);
    const after = value.slice(b);
    if (before.endsWith(open) && after.startsWith(close)) {
      onChange(before.slice(0, -open.length) + selected + after.slice(close.length));
      focusRange(a - open.length, b - open.length);
      return;
    }

    onChange(before + open + selected + close + after);
    focusRange(a + open.length, b + open.length);
  }

  function insertText(snippet: string) {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    onChange(value.slice(0, a) + snippet + value.slice(b));
    focusRange(a + snippet.length, a + snippet.length);
  }

  function openLinkEditor() {
    const el = ref.current;
    const a = el?.selectionStart ?? value.length;
    const b = el?.selectionEnd ?? value.length;
    setLinkRange([a, b]);
    setLinkText(value.slice(a, b));
    setLinkUrl('https://');
    setLinkErr('');
    setEmojiOpen(false);
    setLinkOpen((o) => !o);
  }

  function commitLink() {
    const url = linkUrl.trim();
    if (!/^(https?:\/\/|tg:\/\/)\S+$/.test(url) || /["<>]/.test(url)) {
      setLinkErr('Enter a valid https://, http://, or tg:// link');
      return;
    }
    const text = linkText.trim() || url;
    const [a, b] = linkRange;
    const tag = `<a href="${url}">${text}</a>`;
    onChange(value.slice(0, a) + tag + value.slice(b));
    setLinkOpen(false);
    setLinkErr('');
    focusRange(a + tag.length, a + tag.length);
  }

  function clearFormatting() {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    if (a !== b) {
      const cleaned = value.slice(a, b).replace(SUPPORTED_TAG, '');
      onChange(value.slice(0, a) + cleaned + value.slice(b));
      focusRange(a, a + cleaned.length);
    } else {
      const cleaned = value.replace(SUPPORTED_TAG, '');
      onChange(cleaned);
      focusRange(Math.min(a, cleaned.length), Math.min(a, cleaned.length));
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'b') {
      e.preventDefault();
      applyWrap('<b>', '</b>');
    } else if (k === 'i') {
      e.preventDefault();
      applyWrap('<i>', '</i>');
    } else if (k === 'u') {
      e.preventDefault();
      applyWrap('<u>', '</u>');
    } else if (k === 'x' && e.shiftKey) {
      e.preventDefault();
      applyWrap('<s>', '</s>');
    } else if (k === 'k') {
      e.preventDefault();
      openLinkEditor();
    }
  }

  return (
    <div ref={popoverRef} className="relative overflow-visible rounded-xl border border-line bg-surface focus-within:border-accent">
      <div className="flex flex-wrap items-center gap-0.5 rounded-t-xl border-b border-line bg-subtle/70 p-1">
        {INLINE_FORMATS.map(({ key, icon: Icon, label: name, open, close }) => (
          <button
            key={key}
            type="button"
            title={name}
            aria-label={name}
            onClick={() => applyWrap(open, close)}
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface hover:text-ink"
          >
            <Icon className="size-4" />
          </button>
        ))}

        <span className="mx-1 h-4 w-px bg-line" aria-hidden />

        <button
          type="button"
          title="Insert link (Ctrl+K)"
          aria-label="Insert link"
          onClick={openLinkEditor}
          className={cx(
            'rounded-lg p-1.5 transition-colors',
            linkOpen ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface hover:text-ink',
          )}
        >
          <Link2 className="size-4" />
        </button>

        <button
          type="button"
          title="Insert emoji"
          aria-label="Insert emoji"
          onClick={() => {
            setLinkOpen(false);
            setEmojiOpen((o) => !o);
          }}
          className={cx(
            'rounded-lg p-1.5 transition-colors',
            emojiOpen ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface hover:text-ink',
          )}
        >
          <Smile className="size-4" />
        </button>

        <button
          type="button"
          title="Clear formatting (selection or all)"
          aria-label="Clear formatting"
          onClick={clearFormatting}
          className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          <RemoveFormatting className="size-4" />
        </button>
      </div>

      {linkOpen && (
        <div className="border-b border-line bg-subtle/90 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold">Insert clickable link</span>
            <button type="button" onClick={() => setLinkOpen(false)} className="rounded p-0.5 text-muted hover:text-ink" aria-label="Close link box">
              <X className="size-3.5" />
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              className="field py-1.5 text-xs"
              placeholder="Display text (e.g. Visit site)"
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
            />
            <input
              className="field py-1.5 text-xs"
              placeholder="https://example.com"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkErr('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitLink();
                }
              }}
            />
          </div>
          {linkErr && <p className="mt-1.5 text-xs text-rose-500">{linkErr}</p>}
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setLinkOpen(false)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium hover:bg-subtle"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={commitLink}
              className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90"
            >
              Insert link
            </button>
          </div>
        </div>
      )}

      {emojiOpen && (
        <div className="border-b border-line bg-subtle/90 p-2.5">
          <div className="space-y-2">
            {EMOJI_GROUPS.map((g) => (
              <div key={g.label}>
                <p className="mb-1 text-[10px] font-semibold tracking-wider text-muted uppercase">{g.label}</p>
                <div className="flex flex-wrap gap-1">
                  {g.items.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => insertText(emoji)}
                      className="grid size-7 place-items-center rounded-lg text-base hover:bg-surface"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <textarea
        ref={ref}
        rows={rows}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label={label}
        className="block w-full resize-y bg-surface px-3.5 py-3 text-sm leading-relaxed outline-none"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-line bg-subtle/60 px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Insert:</span>
          {PLACEHOLDERS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => insertText(`{${p}}`)}
              className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[11px] hover:border-accent hover:text-accent"
            >
              {`{${p}}`}
            </button>
          ))}
        </div>
        <span className="hidden text-[11px] text-muted sm:inline">Ctrl+B / I / U / K</span>
      </div>
    </div>
  );
}
