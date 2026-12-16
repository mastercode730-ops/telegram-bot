import {
  Bold,
  ChevronDown,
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
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { cx } from './ui';

const PLACEHOLDERS: readonly { token: string; label: string; emoji: string }[] = [
  { token: 'first_name', label: 'Member Name', emoji: '👤' },
  { token: 'group_name', label: 'Group Name', emoji: '👥' },
  { token: 'username', label: '@Username', emoji: '🆔' },
  { token: 'full_name', label: 'Full Name', emoji: '📛' },
];

type FormatKey = 'b' | 'i' | 'u' | 's' | 'tg-spoiler' | 'blockquote' | 'code' | 'pre';

const PRIMARY_FORMATS: readonly { key: FormatKey; icon: typeof Bold; label: string; short: string }[] = [
  { key: 'b', icon: Bold, label: 'Bold (Ctrl+B)', short: 'Bold' },
  { key: 'i', icon: Italic, label: 'Italic (Ctrl+I)', short: 'Italic' },
  { key: 'u', icon: Underline, label: 'Underline (Ctrl+U)', short: 'Underline' },
];

const EXTRA_FORMATS: readonly { key: FormatKey; icon: typeof Bold; label: string; short: string }[] = [
  { key: 's', icon: Strikethrough, label: 'Strikethrough (Ctrl+Shift+X)', short: 'Strike' },
  { key: 'tg-spoiler', icon: EyeOff, label: 'Hidden Spoiler', short: 'Spoiler' },
  { key: 'blockquote', icon: Quote, label: 'Quote box', short: 'Quote' },
  { key: 'code', icon: Code, label: 'Inline code', short: 'Code' },
  { key: 'pre', icon: FileCode2, label: 'Code block', short: 'Block' },
];

const EMOJI_GROUPS: { label: string; items: string[] }[] = [
  { label: 'Popular', items: ['👋', '🔥', '⚡', '💎', '🎉', '✨', '❤️', '🙏', '✅', '🚀', '🎁', '💯'] },
  { label: 'Sports & Alerts', items: ['🏏', '⚽', '🎾', '🎮', '🏆', '🥇', '📣', '🔔', '⏰', '📌', '💥', '🌟'] },
  { label: 'Contact & Links', items: ['📲', '☎️', '💬', '📩', '🔗', '👉', '👇', '☑️', '🔒', '🛡️', '💰', '🎯'] },
];

const TAG_RE =
  /<(\/?)(b|i|u|s|code|pre|blockquote|tg-spoiler)>|<a href="((?:https?:\/\/|tg:\/\/)[^"<>\s]+|\{bot_link\})">|<\/a>/g;

const SAFE_HREF_RE = /^(?:(?:https?:\/\/|tg:\/\/)[^"<>\s]+|\{bot_link\})$/;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}

function textToHtml(s: string): string {
  return escapeHtml(s).replace(/\r?\n/g, '<br>');
}

/** Converts Telegram-safe HTML (e.g. `<b>Hi</b>`) into safe, styled DOM HTML for the WYSIWYG editor. */
function telegramHtmlToEditorHtml(tgHtml: string): string {
  if (!tgHtml) return '';
  const stack: string[] = [];
  let out = '';
  let last = 0;

  const closeTag = (tag: string) => {
    if (tag === 'tg-spoiler') return '</span>';
    return `</${tag}>`;
  };

  for (const m of tgHtml.matchAll(TAG_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out += textToHtml(tgHtml.slice(last, idx));
    last = idx + m[0].length;

    if (m[1] === '/' || m[0] === '</a>') {
      const target = m[0] === '</a>' ? 'a' : m[2];
      const pos = stack.lastIndexOf(target);
      if (pos !== -1) {
        while (stack.length > pos) {
          out += closeTag(stack.pop()!);
        }
      }
    } else if (m[3] !== undefined) {
      const href = m[3];
      stack.push('a');
      out += `<a href="${escapeAttr(href)}" data-tg-href="${escapeAttr(href)}" title="${escapeAttr(href)}">`;
    } else {
      const tag = m[2];
      stack.push(tag);
      if (tag === 'tg-spoiler') {
        out += '<span data-tg-spoiler="1">';
      } else {
        out += `<${tag}>`;
      }
    }
  }

  if (last < tgHtml.length) out += textToHtml(tgHtml.slice(last));
  while (stack.length > 0) {
    out += closeTag(stack.pop()!);
  }
  return out;
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'BLOCKQUOTE', 'PRE', 'LI']);

function serializeChildren(parent: Node, insidePre: boolean): string {
  let out = '';
  const children = Array.from(parent.childNodes);

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === Node.TEXT_NODE) {
      const raw = (child.nodeValue ?? '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
      out += raw;
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as HTMLElement;
    const tag = el.tagName.toUpperCase();

    if (tag === 'BR') {
      // Skip a single browser sentinel <br> when it's the only/trailing filler inside an empty block
      const isOnlyChildInBlock =
        children.length === 1 && parent.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((parent as HTMLElement).tagName.toUpperCase());
      if (!isOnlyChildInBlock) {
        out += '\n';
      }
      continue;
    }

    const inner = serializeChildren(el, insidePre || tag === 'PRE');

    if (tag === 'B' || tag === 'STRONG') {
      out += inner ? `<b>${inner}</b>` : '';
    } else if (tag === 'I' || tag === 'EM') {
      out += inner ? `<i>${inner}</i>` : '';
    } else if (tag === 'U' || tag === 'INS') {
      out += inner ? `<u>${inner}</u>` : '';
    } else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
      out += inner ? `<s>${inner}</s>` : '';
    } else if (tag === 'CODE') {
      out += inner ? (insidePre ? inner : `<code>${inner}</code>`) : '';
    } else if (tag === 'PRE') {
      const prefix = out.length > 0 && !out.endsWith('\n') ? '\n' : '';
      const cleaned = inner.replace(/^\n+|\n+$/g, '');
      out += cleaned ? `${prefix}<pre>${cleaned}</pre>` : '';
      if (i < children.length - 1 && cleaned) out += '\n';
    } else if (tag === 'BLOCKQUOTE') {
      const prefix = out.length > 0 && !out.endsWith('\n') ? '\n' : '';
      const cleaned = inner.replace(/^\n+|\n+$/g, '');
      out += cleaned ? `${prefix}<blockquote>${cleaned}</blockquote>` : '';
      if (i < children.length - 1 && cleaned) out += '\n';
    } else if (tag === 'A') {
      const href = (el.getAttribute('data-tg-href') || el.getAttribute('href') || '').trim();
      if (inner && SAFE_HREF_RE.test(href)) {
        out += `<a href="${href}">${inner}</a>`;
      } else {
        out += inner;
      }
    } else if (el.getAttribute('data-tg-spoiler') === '1' || tag === 'TG-SPOILER') {
      out += inner ? `<tg-spoiler>${inner}</tg-spoiler>` : '';
    } else if (tag === 'SPAN') {
      let wrapped = inner;
      if (wrapped) {
        const fw = el.style.fontWeight;
        const fs = el.style.fontStyle;
        const td = `${el.style.textDecoration || ''} ${el.style.textDecorationLine || ''}`;
        if (fw === 'bold' || fw === 'bolder' || Number(fw) >= 600) wrapped = `<b>${wrapped}</b>`;
        if (fs === 'italic' || fs === 'oblique') wrapped = `<i>${wrapped}</i>`;
        if (td.includes('underline')) wrapped = `<u>${wrapped}</u>`;
        if (td.includes('line-through')) wrapped = `<s>${wrapped}</s>`;
      }
      out += wrapped;
    } else if (tag === 'DIV' || tag === 'P' || tag === 'LI') {
      if (i > 0 && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      out += inner;
      if (i < children.length - 1 && !out.endsWith('\n')) {
        out += '\n';
      }
    } else {
      out += inner;
    }
  }

  return out;
}

/** Converts the contentEditable DOM back into clean Telegram HTML. */
function editorDomToTelegramHtml(root: HTMLElement): string {
  let out = serializeChildren(root, false);
  // Collapse redundant adjacent identical inline tags like `</b><b>`
  let prev = '';
  while (prev !== out) {
    prev = out;
    out = out
      .replace(/<\/(b|i|u|s|code|tg-spoiler)><\1>/g, '')
      .replace(/<(b|i|u|s|code|pre|blockquote|tg-spoiler)><\/\1>/g, '');
  }
  // If the editor only contains a single browser-generated trailing newline with nothing else, treat as empty
  if (out === '\n' && root.textContent === '') return '';
  return out;
}

function findAncestor(node: Node | null, root: HTMLElement, predicate: (el: HTMLElement) => boolean): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && predicate(cur as HTMLElement)) {
      return cur as HTMLElement;
    }
    cur = cur.parentNode;
  }
  return null;
}

function unwrapElement(el: HTMLElement) {
  const parent = el.parentNode;
  if (!parent) return;
  const first = el.firstChild;
  const last = el.lastChild;
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
  if (first && last) {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.setStartBefore(first);
      range.setEndAfter(last);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
}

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
  const editorRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string | null>(null);
  const savedRangeRef = useRef<Range | null>(null);

  const [activeFormats, setActiveFormats] = useState<Set<string>>(() => new Set());
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkErr, setLinkErr] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const syncDomFromValue = useCallback((nextVal: string) => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = telegramHtmlToEditorHtml(nextVal);
    lastEmittedRef.current = nextVal;
  }, []);

  // Sync external `value` changes (initial mount, template load, reset, "+ Insert masked group link") without disturbing typing cursor.
  useLayoutEffect(() => {
    if (value !== lastEmittedRef.current) {
      syncDomFromValue(value);
    }
  }, [value, syncDomFromValue]);

  const emitChange = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const next = editorDomToTelegramHtml(el);
    lastEmittedRef.current = next;
    onChange(next);
  }, [onChange]);

  const refreshActiveFormats = useCallback(() => {
    const el = editorRef.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) {
      setActiveFormats(new Set());
      return;
    }
    const anchor = sel.anchorNode;
    if (!anchor || !el.contains(anchor)) {
      return;
    }
    const next = new Set<string>();
    try {
      if (document.queryCommandState('bold')) next.add('b');
      if (document.queryCommandState('italic')) next.add('i');
      if (document.queryCommandState('underline')) next.add('u');
      if (document.queryCommandState('strikeThrough')) next.add('s');
    } catch {
      // Ignore queryCommandState errors in detached frames
    }
    if (findAncestor(anchor, el, (n) => n.getAttribute('data-tg-spoiler') === '1')) next.add('tg-spoiler');
    if (findAncestor(anchor, el, (n) => n.tagName === 'BLOCKQUOTE')) next.add('blockquote');
    if (findAncestor(anchor, el, (n) => n.tagName === 'CODE')) next.add('code');
    if (findAncestor(anchor, el, (n) => n.tagName === 'PRE')) next.add('pre');
    if (findAncestor(anchor, el, (n) => n.tagName === 'A')) next.add('a');
    setActiveFormats(next);
  }, []);

  useEffect(() => {
    const onSel = () => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (el && sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        savedRangeRef.current = sel.getRangeAt(0).cloneRange();
        refreshActiveFormats();
      }
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [refreshActiveFormats]);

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

  function ensureSelectionInsideEditor(): Range | null {
    const el = editorRef.current;
    if (!el) return null;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return null;
    if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      return sel.getRangeAt(0);
    }
    if (savedRangeRef.current && el.contains(savedRangeRef.current.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
      return sel.getRangeAt(0);
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }

  function toggleCustomElement(tag: 'tg-spoiler' | 'blockquote' | 'code' | 'pre') {
    const el = editorRef.current;
    if (!el) return;
    const range = ensureSelectionInsideEditor();
    if (!range) return;

    const matcher =
      tag === 'tg-spoiler'
        ? (n: HTMLElement) => n.getAttribute('data-tg-spoiler') === '1'
        : (n: HTMLElement) => n.tagName.toLowerCase() === tag;

    const existing = findAncestor(range.commonAncestorContainer, el, matcher);
    if (existing) {
      unwrapElement(existing);
      emitChange();
      refreshActiveFormats();
      return;
    }

    const wrapper =
      tag === 'tg-spoiler'
        ? (() => {
            const s = document.createElement('span');
            s.setAttribute('data-tg-spoiler', '1');
            return s;
          })()
        : document.createElement(tag);

    if (range.collapsed) {
      const zwsp = document.createTextNode('\u200B');
      wrapper.appendChild(zwsp);
      range.insertNode(wrapper);
      const sel = window.getSelection();
      if (sel) {
        const nextRange = document.createRange();
        nextRange.setStart(zwsp, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
    } else {
      const frag = range.extractContents();
      wrapper.appendChild(frag);
      range.insertNode(wrapper);
      const sel = window.getSelection();
      if (sel) {
        const nextRange = document.createRange();
        nextRange.selectNodeContents(wrapper);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
    }

    emitChange();
    refreshActiveFormats();
  }

  function applyFormat(key: FormatKey) {
    const range = ensureSelectionInsideEditor();
    if (!range) return;

    if (key === 'b') {
      document.execCommand('bold');
      emitChange();
      refreshActiveFormats();
    } else if (key === 'i') {
      document.execCommand('italic');
      emitChange();
      refreshActiveFormats();
    } else if (key === 'u') {
      document.execCommand('underline');
      emitChange();
      refreshActiveFormats();
    } else if (key === 's') {
      document.execCommand('strikeThrough');
      emitChange();
      refreshActiveFormats();
    } else {
      toggleCustomElement(key);
    }
  }

  function insertPlainText(snippet: string) {
    const range = ensureSelectionInsideEditor();
    if (!range) return;
    range.deleteContents();
    const lines = snippet.split(/\r?\n/);
    const frag = document.createDocumentFragment();
    let lastNode: Node | null = null;
    lines.forEach((line, idx) => {
      if (idx > 0) {
        lastNode = document.createElement('br');
        frag.appendChild(lastNode);
      }
      if (line.length > 0) {
        lastNode = document.createTextNode(line);
        frag.appendChild(lastNode);
      }
    });
    if (lastNode) {
      range.insertNode(frag);
      const sel = window.getSelection();
      if (sel) {
        const nextRange = document.createRange();
        nextRange.setStartAfter(lastNode);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRangeRef.current = nextRange.cloneRange();
      }
    }
    emitChange();
    refreshActiveFormats();
  }

  function openLinkEditor() {
    const el = editorRef.current;
    const sel = window.getSelection();
    let selectedText = '';
    let existingUrl = 'https://';

    if (el && sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0);
      savedRangeRef.current = range.cloneRange();
      selectedText = range.toString();
      const existingA = findAncestor(range.commonAncestorContainer, el, (n) => n.tagName === 'A');
      if (existingA) {
        existingUrl = existingA.getAttribute('data-tg-href') || existingA.getAttribute('href') || 'https://';
        if (!selectedText) selectedText = existingA.textContent ?? '';
      }
    }

    setLinkText(selectedText);
    setLinkUrl(existingUrl);
    setLinkErr('');
    setEmojiOpen(false);
    setLinkOpen((o) => !o);
  }

  function commitLink() {
    const url = linkUrl.trim();
    if (!SAFE_HREF_RE.test(url)) {
      setLinkErr('Enter a valid https://, http://, or tg:// link');
      return;
    }
    const text = linkText.trim() || url;
    const el = editorRef.current;
    if (!el) return;

    const range = ensureSelectionInsideEditor();
    if (!range) return;

    // If editing inside an existing <a>, replace it cleanly
    const existingA = findAncestor(range.commonAncestorContainer, el, (n) => n.tagName === 'A');
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.setAttribute('data-tg-href', url);
    a.setAttribute('title', url);
    a.textContent = text;

    if (existingA) {
      existingA.replaceWith(a);
    } else {
      range.deleteContents();
      range.insertNode(a);
    }

    // Place caret right after the link (with a normal space if at end so user isn't trapped inside the link)
    const sel = window.getSelection();
    if (sel) {
      const space = document.createTextNode(' ');
      a.after(space);
      const nextRange = document.createRange();
      nextRange.setStartAfter(space);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      savedRangeRef.current = nextRange.cloneRange();
    }

    setLinkOpen(false);
    setLinkErr('');
    emitChange();
    refreshActiveFormats();
  }

  function clearFormatting() {
    const el = editorRef.current;
    if (!el) return;
    const range = ensureSelectionInsideEditor();
    if (range && !range.collapsed) {
      const plain = range.toString();
      insertPlainText(plain);
      return;
    }
    // Clear all formatting across the entire message while preserving text and line breaks
    const plain = editorDomToTelegramHtml(el).replace(TAG_RE, '');
    syncDomFromValue(plain);
    onChange(plain);
    refreshActiveFormats();
  }

  function onPaste(e: ClipboardEvent<HTMLDivElement>) {
    e.preventDefault();
    const plain = e.clipboardData.getData('text/plain');
    if (plain) insertPlainText(plain);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        applyFormat('b');
      } else if (k === 'i') {
        e.preventDefault();
        applyFormat('i');
      } else if (k === 'u') {
        e.preventDefault();
        applyFormat('u');
      } else if (k === 'x' && e.shiftKey) {
        e.preventDefault();
        applyFormat('s');
      } else if (k === 'k') {
        e.preventDefault();
        openLinkEditor();
      }
      return;
    }

    // Pressing Enter inside a blockquote or code block with Shift+Enter inserts a newline;
    // pressing Enter at the end of a blockquote/pre when on a trailing empty line exits the block cleanly.
    if (e.key === 'Enter' && !e.shiftKey) {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (el && sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const block = findAncestor(range.startContainer, el, (n) => n.tagName === 'BLOCKQUOTE' || n.tagName === 'PRE');
        if (block) {
          e.preventDefault();
          const br = document.createElement('br');
          range.deleteContents();
          range.insertNode(br);
          const nextRange = document.createRange();
          nextRange.setStartAfter(br);
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
          emitChange();
        }
      }
    }
  }

  const isEmpty = !value || value.replace(TAG_RE, '').trim().length === 0;
  const minHeightPx = Math.max(88, rows * 22);

  return (
    <div ref={popoverRef} className="relative overflow-visible rounded-xl border border-line bg-surface focus-within:border-accent">
      <div className="flex flex-wrap items-center gap-1 rounded-t-xl border-b border-line bg-subtle/70 p-1.5">
        {PRIMARY_FORMATS.map(({ key, icon: Icon, label: name, short }) => {
          const active = activeFormats.has(key);
          return (
            <button
              key={key}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormat(key)}
              className={cx(
                'inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors',
                active ? 'bg-accent text-white shadow-xs' : 'text-muted hover:bg-surface hover:text-ink',
              )}
            >
              <Icon className="size-3.5" />
              <span className="hidden sm:inline">{short}</span>
            </button>
          );
        })}

        <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />

        <button
          type="button"
          title="Insert link (Ctrl+K)"
          aria-label="Insert link"
          aria-pressed={linkOpen || activeFormats.has('a')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={openLinkEditor}
          className={cx(
            'inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors',
            linkOpen || activeFormats.has('a') ? 'bg-accent text-white shadow-xs' : 'text-muted hover:bg-surface hover:text-ink',
          )}
        >
          <Link2 className="size-3.5" />
          <span className="hidden sm:inline">Link</span>
        </button>

        <button
          type="button"
          title="Insert emoji"
          aria-label="Insert emoji"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setLinkOpen(false);
            setEmojiOpen((o) => !o);
          }}
          className={cx(
            'inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors',
            emojiOpen ? 'bg-accent text-white shadow-xs' : 'text-muted hover:bg-surface hover:text-ink',
          )}
        >
          <Smile className="size-3.5" />
          <span className="hidden sm:inline">Emoji</span>
        </button>

        <button
          type="button"
          title="More styles (Strike, Spoiler, Quote, Code)"
          aria-label="More styles"
          aria-expanded={moreOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setMoreOpen((v) => !v)}
          className={cx(
            'inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors',
            moreOpen ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface hover:text-ink',
          )}
        >
          <span>More</span>
          <ChevronDown className={cx('size-3.5 transition-transform', moreOpen && 'rotate-180')} />
        </button>

        <button
          type="button"
          title="Remove all text styling"
          aria-label="Clear formatting"
          onMouseDown={(e) => e.preventDefault()}
          onClick={clearFormatting}
          className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          <RemoveFormatting className="size-3.5" />
          <span className="hidden md:inline">Clear</span>
        </button>
      </div>

      {moreOpen && (
        <div className="flex flex-wrap items-center gap-1 border-b border-line bg-subtle/40 px-2 py-1.5">
          {EXTRA_FORMATS.map(({ key, icon: Icon, label: name, short }) => {
            const active = activeFormats.has(key);
            return (
              <button
                key={key}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyFormat(key)}
                className={cx(
                  'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors',
                  active ? 'bg-accent text-white' : 'text-muted hover:bg-surface hover:text-ink',
                )}
              >
                <Icon className="size-3.5" />
                <span>{short}</span>
              </button>
            );
          })}
        </div>
      )}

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
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertPlainText(emoji)}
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

      <div
        ref={editorRef}
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder ?? 'Write your message…'}
        data-empty={isEmpty ? 'true' : 'false'}
        onInput={emitChange}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onKeyUp={refreshActiveFormats}
        onMouseUp={refreshActiveFormats}
        style={{ minHeight: `${minHeightPx}px` }}
        className="tg-rich-editor block max-h-96 w-full resize-y overflow-y-auto bg-surface px-3.5 py-3 text-sm leading-relaxed outline-none"
      />

      {required && (
        <input
          type="text"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={isEmpty ? '' : 'ok'}
          onChange={() => {}}
          className="pointer-events-none absolute bottom-0 left-1/2 h-px w-px opacity-0"
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-line bg-subtle/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-muted">Auto-fill:</span>
          {PLACEHOLDERS.map(({ token, label: pLabel, emoji }) => (
            <button
              key={token}
              type="button"
              title={`Automatically inserts ${pLabel} ({${token}})`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertPlainText(`{${token}}`)}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
            >
              <span aria-hidden>{emoji}</span>
              <span>{pLabel}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
