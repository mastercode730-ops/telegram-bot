/**
 * Message formatting. Only Telegram's supported HTML tags are recognised;
 * everything else (including a stray "<" or "&") is treated as plain text and escaped.
 */
const TAG = /<(\/?)(b|i|u|s|code|pre|blockquote|tg-spoiler)>|<a href="((?:https?:\/\/|tg:\/\/)[^"<>\s]+)">|<\/a>/g;

export const PLACEHOLDERS = ['first_name', 'last_name', 'full_name', 'username', 'group_name'] as const;
export type Vars = Record<(typeof PLACEHOLDERS)[number], string>;

export const CAPTION_LIMIT = 1024;
export const TEXT_LIMIT = 4096;

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function render(body: string, vars: Vars) {
  let html = '';
  let plain = '';
  let length = 0;
  let last = 0;
  let error: string | null = null;
  const stack: string[] = [];

  const text = (chunk: string) => {
    const filled = chunk.replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(vars, key) ? vars[key as keyof Vars] : all));
    length += filled.length;
    plain += filled;
    html += escapeHtml(filled);
  };

  for (const m of body.matchAll(TAG)) {
    text(body.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === '/' || m[0] === '</a>';
    const name = m[2] ?? 'a';
    if (closing) {
      if (stack.pop() !== name) error ??= `The closing </${name}> tag does not match an opening tag.`;
    } else {
      stack.push(name);
    }
    html += m[3] ? `<a href="${m[3].replace(/&/g, '&amp;')}">` : m[0];
  }
  text(body.slice(last));
  if (stack.length) error ??= `The <${stack.at(-1)}> tag is not closed.`;
  return { html, plain, length, error };
}

export function buildVars(
  user: { first_name?: string | null; last_name?: string | null; username?: string | null },
  groupName: string,
): Vars {
  const first = user.first_name ?? '';
  const last = user.last_name ?? '';
  return {
    first_name: first,
    last_name: last,
    full_name: `${first} ${last}`.trim(),
    username: user.username ? `@${user.username}` : first,
    group_name: groupName,
  };
}
