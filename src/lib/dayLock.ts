/**
 * One change to a day at a time: a save, a deletion and a retry of an earlier
 * one never overlap, in this tab or (where the browser supports it) another.
 */

/** Give up waiting for another tab after this long. */
const LOCK_WAIT_MS = 60_000;

/** Another tab is still saving or deleting this day. */
export class DayBusyError extends Error {
  constructor() {
    super('This day is still being saved in another tab');
    this.name = 'DayBusyError';
  }
}

const tails = new Map<string, Promise<void>>();
const sends = new Map<string, Set<AbortController>>();
const keyOf = (pubkey: string, dateString: string) => `gratefulday:day:${pubkey}:${dateString}`;

const tabLocks = () => (typeof navigator !== 'undefined' ? navigator.locks : undefined);

/** Whether a lock also keeps other tabs out. */
export const locksOtherTabs = () => !!tabLocks()?.request;

/**
 * Resolves with the function that releases the lock. With `wait: false`,
 * resolves with null when the day is locked.
 */
export function lockDay(pubkey: string, dateString: string, options: { wait: false }): Promise<(() => void) | null>;
export function lockDay(pubkey: string, dateString: string): Promise<() => void>;
export async function lockDay(
  pubkey: string,
  dateString: string,
  { wait = true }: { wait?: boolean } = {}
): Promise<(() => void) | null> {
  const key = keyOf(pubkey, dateString);
  const locks = tabLocks();
  if (locks?.request) {
    return new Promise((resolve, reject) => {
      const options = wait ? { signal: AbortSignal.timeout(LOCK_WAIT_MS) } : { ifAvailable: true };
      locks
        .request(key, options, (lock) => {
          if (!lock) return resolve(null);
          return new Promise<void>((release) => resolve(release));
        })
        .catch(() => reject(new DayBusyError()));
    });
  }

  const previous = tails.get(key);
  if (previous && !wait) return null;
  let release!: () => void;
  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  tails.set(key, tail);
  await previous;
  return () => {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  };
}

/** Register sends (or a retry) of this day, so that a newer change can stop them. */
export function trackDaySend(pubkey: string, dateString: string): { signal: AbortSignal; done: () => void } {
  const key = keyOf(pubkey, dateString);
  const controller = new AbortController();
  const running = sends.get(key) ?? new Set();
  sends.set(key, running.add(controller));
  return {
    signal: controller.signal,
    done: () => {
      running.delete(controller);
      if (running.size === 0 && sends.get(key) === running) sends.delete(key);
    },
  };
}

/** A newer change of this day is starting: close what is still being sent. */
export function stopDaySends(pubkey: string, dateString: string): void {
  for (const controller of sends.get(keyOf(pubkey, dateString)) ?? []) controller.abort();
}

/** Test-only: forget every lock and send. */
export function resetDayLocks(): void {
  tails.clear();
  sends.clear();
}
