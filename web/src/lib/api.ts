export const APP_BASE = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
export const apiUrl = (path: string) => `${APP_BASE}/api${path}`;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type SignOutReason = 'manual' | 'expired';
let onSignedOut: (reason: SignOutReason) => void = () => {};
export const setSignedOutHandler = (fn: (reason: SignOutReason) => void) => (onSignedOut = fn);

// Tracks real user interaction so background polling in an unattended tab does not keep sessions alive overnight.
const INTERACTION_WINDOW_MS = 2 * 60_000;
let lastInteractionAt = Date.now();
if (typeof window !== 'undefined') {
  const bump = () => {
    lastInteractionAt = Date.now();
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const) {
    window.addEventListener(ev, bump, { passive: true });
  }
}

let seenWebVersion: string | null = null;
let reloadScheduled = false;

export async function api<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown; background?: boolean } = {},
): Promise<T> {
  const { method = 'GET', body, background } = options;
  const isForm = body instanceof FormData;
  const isIdlePoll =
    background === true ||
    (method === 'GET' && Date.now() - lastInteractionAt > INTERACTION_WINDOW_MS);
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: {
        'X-Requested-With': 'admin',
        ...(isIdlePoll ? { 'X-Background-Poll': '1' } : {}),
        ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Is it running?');
  }
  const serverVersion = res.headers.get('x-web-version');
  if (serverVersion && serverVersion !== 'dev') {
    if (seenWebVersion === null) {
      seenWebVersion = serverVersion;
    } else if (seenWebVersion !== serverVersion && !reloadScheduled && typeof window !== 'undefined') {
      reloadScheduled = true;
      window.location.reload();
    }
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') {
      onSignedOut('expired');
    }
    throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function query(params: Record<string, string | number | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  return s.size ? `?${s}` : '';
}
