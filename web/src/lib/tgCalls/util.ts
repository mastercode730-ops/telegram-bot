export type SignalingTimer = (callback: () => void, delayMs: number) => () => void;

export const DEBUG = false;
export const DEBUG_CALLS = false;

export function logDebugMessage(..._args: unknown[]) {}

export const debugConsole = {
  log: (..._args: unknown[]) => {},
  warn: (..._args: unknown[]) => {},
  error: (..._args: unknown[]) => {},
};

export function isLiteralObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

export function unique<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

export function uniqueByField<T>(arr: T[], field: keyof T): T[] {
  const seen = new Set<unknown>();
  const out: T[] = [];
  for (const item of arr) {
    const v = item[field];
    if (!seen.has(v)) {
      seen.add(v);
      out.push(item);
    }
  }
  return out;
}

export function areSortedArraysEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) {
    if (k in obj) out[k] = obj[k];
  }
  return out;
}
