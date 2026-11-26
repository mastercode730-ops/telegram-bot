export const fullName = (p: { first_name?: string; last_name?: string | null }) =>
  `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || 'Unnamed';

export const dateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export function timeAgo(value: string) {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ] as const) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return 'just now';
}

export const SOURCE_LABELS: Record<string, string> = {
  join_request: 'Join request',
  invite_link: 'Invite link',
  direct: 'Added or joined directly',
  activity: 'Seen in the group',
};
