import { ArrowUpRight, Send } from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';

// Same tag rules as the server (server/src/format.ts).
const TAG = /<(\/?)(b|i|u|s|code)>|<a href="((?:https?:\/\/|tg:\/\/)[^"<>\s]+)">|<\/a>/g;

export const SAMPLE: Record<string, string> = {
  first_name: 'Rahul',
  last_name: 'Sharma',
  full_name: 'Rahul Sharma',
  username: '@rahul',
  group_name: 'Your Group',
};

const fill = (s: string) => s.replace(/\{(\w+)\}/g, (all, k) => SAMPLE[k] ?? all);

export const visibleLength = (body: string) => fill(body.replace(TAG, '')).length;

/** Turns the supported tags into React elements. User text is never inserted as raw HTML. */
export function formatMessage(body: string): ReactNode[] {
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
      code: <code key={k} className="rounded bg-black/10 px-1 font-mono text-[0.9em]">{children}</code>,
      a: <span key={k} className="text-blue-600 underline dark:text-sky-300">{children}</span>,
    };
    stack.at(-1)!.children.push(styles[tag]);
  };
  for (const m of body.matchAll(TAG)) {
    stack.at(-1)!.children.push(fill(body.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] === '/' || m[0] === '</a>') {
      if (stack.length > 1) close();
    } else stack.push({ tag: m[2] ?? 'a', children: [] });
  }
  stack.at(-1)!.children.push(fill(body.slice(last)));
  while (stack.length > 1) close();
  return stack[0].children;
}

function Bubble({ children }: { children: ReactNode }) {
  return (
    <motion.div layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="max-w-[92%] overflow-hidden rounded-2xl rounded-bl-md bg-white text-[13px] leading-relaxed text-slate-900 shadow dark:bg-slate-800 dark:text-slate-100">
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

export function MessagePreview({ botName, body, imageUrl, buttons, followUp }: {
  botName: string;
  body: string;
  imageUrl: string | null;
  buttons: string[];
  followUp?: string;
}) {
  const split = imageUrl !== null && visibleLength(body) > 1024;
  const image = imageUrl && <img src={imageUrl} alt="Message attachment" className="max-h-56 w-full object-cover" />;
  const text = (
    <p className="px-3 py-2 break-words whitespace-pre-wrap">
      {body ? formatMessage(body) : <span className="text-slate-400">Your message will appear here…</span>}
    </p>
  );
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
        {split ? (
          <>
            <Bubble>{image}</Bubble>
            <Bubble>{text}</Bubble>
          </>
        ) : (
          <Bubble>
            {image}
            {text}
          </Bubble>
        )}
        {buttons.map((label, i) => (
          <KeyButton key={i} label={label || 'Button'} />
        ))}
        {followUp && (
          <>
            <p className="mx-auto mt-3 w-fit rounded-full bg-slate-900/25 px-3 py-1 text-[11px] text-white">After they tap Start</p>
            <Bubble>
              <p className="px-3 py-2 break-words whitespace-pre-wrap">{formatMessage(followUp)}</p>
            </Bubble>
          </>
        )}
      </div>
    </div>
  );
}
