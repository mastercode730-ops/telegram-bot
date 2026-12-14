import { ArrowUpRight, Play, Send } from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import { formatDuration } from './VoiceRecorder';

// Same tag rules as the server (server/src/format.ts).
const TAG = /<(\/?)(b|i|u|s|code|pre|blockquote|tg-spoiler)>|<a href="((?:https?:\/\/|tg:\/\/)[^"<>\s]+|\{bot_link\})">|<\/a>/g;

export const SAMPLE: Record<string, string> = {
  first_name: 'Rahul',
  last_name: 'Sharma',
  full_name: 'Rahul Sharma',
  username: '@rahul',
  group_name: 'Your Group',
};

const fill = (s: string) => s.replace(/\{(\w+)\}/g, (all, k) => SAMPLE[k] ?? all);

export const visibleLength = (body: string) => fill(body.replace(TAG, '')).length;

function Spoiler({ children }: { children: ReactNode }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <span
      role="button"
      tabIndex={0}
      title={revealed ? 'Click to hide spoiler' : 'Click to reveal spoiler'}
      onClick={() => setRevealed((v) => !v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setRevealed((v) => !v);
        }
      }}
      className={
        revealed
          ? 'cursor-pointer rounded bg-slate-500/15 px-1 transition'
          : 'cursor-pointer rounded bg-slate-500/35 px-1 text-transparent blur-[3px] select-none transition'
      }
    >
      {children}
    </span>
  );
}

/** Turns the supported tags into React elements. User text is never inserted as raw HTML. */
export function formatMessage(body: string, fillPlaceholders = true): ReactNode[] {
  const renderText = (s: string) => (fillPlaceholders ? fill(s) : s);
  type Node = { tag: string; children: ReactNode[] };
  const stack: Node[] = [{ tag: '', children: [] }];
  let key = 0;
  let last = 0;
  const close = () => {
    const { tag, children } = stack.pop()!;
    const k = key++;
    const styles: Record<string, ReactNode> = {
      b: <b key={k}>{children}</b>,
      i: <i key={k}>{children}</i>,
      u: <u key={k}>{children}</u>,
      s: <s key={k}>{children}</s>,
      code: (
        <code key={k} className="rounded bg-black/10 px-1 font-mono text-[0.9em] dark:bg-white/10">
          {children}
        </code>
      ),
      pre: (
        <pre key={k} className="my-1 overflow-x-auto rounded-lg bg-black/10 p-2 font-mono text-[11.5px] leading-snug dark:bg-black/35">
          {children}
        </pre>
      ),
      blockquote: (
        <blockquote key={k} className="my-1 border-l-2 border-blue-500 bg-blue-500/10 py-1 pr-2 pl-2.5 text-[12px] dark:border-sky-400 dark:bg-sky-400/10">
          {children}
        </blockquote>
      ),
      'tg-spoiler': <Spoiler key={k}>{children}</Spoiler>,
      a: (
        <span key={k} className="text-blue-600 underline dark:text-sky-300">
          {children}
        </span>
      ),
    };
    stack.at(-1)!.children.push(styles[tag]);
  };
  for (const m of body.matchAll(TAG)) {
    stack.at(-1)!.children.push(renderText(body.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] === '/' || m[0] === '</a>') {
      if (stack.length > 1) close();
    } else stack.push({ tag: m[2] ?? 'a', children: [] });
  }
  stack.at(-1)!.children.push(renderText(body.slice(last)));
  while (stack.length > 1) close();
  return stack[0].children;
}

function Bubble({ children }: { children: ReactNode }) {
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="max-w-[92%] overflow-hidden rounded-2xl rounded-bl-md bg-white text-[13px] leading-relaxed text-slate-900 shadow dark:bg-slate-800 dark:text-slate-100"
    >
      {children}
    </motion.div>
  );
}

const KeyButton = ({ label }: { label: string }) => (
  <div className="relative max-w-[92%] truncate rounded-lg bg-slate-900/35 px-5 py-2 text-center text-xs font-medium text-white backdrop-blur">
    {label}
    <ArrowUpRight className="absolute top-1 right-1 size-3 opacity-80" />
  </div>
);

const WAVE_BARS = [35, 60, 45, 85, 70, 40, 95, 65, 50, 80, 90, 55, 75, 45, 85, 60, 40, 70, 50, 35];

function VoiceBubble({ durationSec }: { durationSec?: number | null }) {
  return (
    <div className="flex items-center gap-2.5 px-3 py-2.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-blue-500 text-white shadow-sm">
        <Play className="ml-0.5 size-4 fill-current" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center gap-[2px]">
          {WAVE_BARS.map((h, i) => (
            <span
              key={i}
              className="w-[3px] rounded-full bg-blue-500/70 dark:bg-sky-400/75"
              style={{ height: `${Math.max(4, Math.round((h / 100) * 18))}px` }}
            />
          ))}
        </div>
        <p className="mt-0.5 text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
          {durationSec ? formatDuration(durationSec) : 'Voice note'}
        </p>
      </div>
    </div>
  );
}

export function MessagePreview({
  botName,
  body,
  imageUrl,
  voiceUrl,
  voiceDuration,
  buttons,
  followUp,
  verify,
}: {
  botName: string;
  body: string;
  imageUrl: string | null;
  voiceUrl?: string | null;
  voiceDuration?: number | null;
  buttons: string[];
  followUp?: string;
  verify?: { prompt: string; emojis: string[] };
}) {
  const hasBody = body.trim().length > 0;
  const splitImage = imageUrl !== null && visibleLength(body) > 1024;
  const splitVoice = !imageUrl && Boolean(voiceUrl) && visibleLength(body) > 1024;
  const image = imageUrl && <img src={imageUrl} alt="Message attachment" className="max-h-56 w-full object-cover" />;
  const text = (
    <div className="px-3 py-2 break-words whitespace-pre-wrap">
      {hasBody ? formatMessage(body) : <span className="text-slate-400">Your message will appear here…</span>}
    </div>
  );
  const sampleEmojis = verify ? (verify.emojis.length >= 4 ? verify.emojis.slice(0, 4) : ['🍍', '🍌', '🥥', '🍎']) : [];
  const sampleTarget = sampleEmojis[3] ?? '🍎';
  const verifyPrompt = verify
    ? verify.prompt.includes('{emoji}')
      ? verify.prompt.replaceAll('{emoji}', sampleTarget)
      : `${verify.prompt} ${sampleTarget}`
    : '';

  return (
    <div className="mx-auto w-full max-w-xs overflow-hidden rounded-[2rem] border-8 border-slate-900 shadow-xl dark:border-slate-700">
      <div className="flex items-center gap-2.5 bg-white px-4 py-3 dark:bg-slate-900">
        <span className="grid size-8 place-items-center rounded-full bg-linear-to-br from-blue-500 to-indigo-600 text-white">
          <Send className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{botName}</p>
          <p className="text-[11px] text-muted">bot</p>
        </div>
      </div>
      <div className="h-[28rem] space-y-1.5 overflow-y-auto bg-linear-to-b from-sky-200 to-emerald-100 p-2.5 dark:from-slate-950 dark:to-slate-900">
        {imageUrl ? (
          <>
            {splitImage ? (
              <>
                <Bubble>{image}</Bubble>
                {hasBody && <Bubble>{text}</Bubble>}
              </>
            ) : (
              <Bubble>
                {image}
                {hasBody && text}
              </Bubble>
            )}
            {voiceUrl && (
              <Bubble>
                <VoiceBubble durationSec={voiceDuration} />
              </Bubble>
            )}
          </>
        ) : voiceUrl ? (
          splitVoice ? (
            <>
              <Bubble>
                <VoiceBubble durationSec={voiceDuration} />
              </Bubble>
              <Bubble>{text}</Bubble>
            </>
          ) : (
            <Bubble>
              <VoiceBubble durationSec={voiceDuration} />
              {hasBody && text}
            </Bubble>
          )
        ) : (
          <Bubble>{text}</Bubble>
        )}
        {buttons.map((label, i) => (
          <KeyButton key={i} label={label || 'Button'} />
        ))}
        {verify && (
          <>
            <p className="mx-auto mt-3 w-fit rounded-full bg-slate-900/25 px-3 py-1 text-[11px] text-white">
              After they tap Start
            </p>
            <Bubble>
              <div className="px-3 py-2 break-words whitespace-pre-wrap">{formatMessage(verifyPrompt)}</div>
            </Bubble>
            <div className="grid max-w-[92%] grid-cols-4 gap-1">
              {sampleEmojis.map((em, idx) => (
                <div
                  key={`${em}-${idx}`}
                  className="rounded-lg bg-slate-900/35 py-2 text-center text-base text-white backdrop-blur"
                >
                  {em}
                </div>
              ))}
            </div>
          </>
        )}
        {followUp && (
          <>
            <p className="mx-auto mt-3 w-fit rounded-full bg-slate-900/25 px-3 py-1 text-[11px] text-white">
              {verify ? 'After they pick the right emoji' : 'After they tap Start'}
            </p>
            <Bubble>
              <div className="px-3 py-2 break-words whitespace-pre-wrap">{formatMessage(followUp)}</div>
            </Bubble>
          </>
        )}
      </div>
    </div>
  );
}
