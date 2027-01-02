/**
 * Sends the days that not enough relays have yet, for one account, until they
 * do. Every try re-reads the day first (see `judgeDayChange`).
 */

import type { NostrEvent } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';
import { locksOtherTabs, lockDay, trackDaySend } from '@/lib/dayLock';
import {
  type DayRecord,
  acceptDayChange,
  changeToSend,
  delayDayChange,
  failDayChange,
  getDayRecord,
  getDayRecords,
  removeDayChange,
  stopDayChange,
  subscribeDayOutbox,
} from '@/lib/dayOutbox';
import { dayFilters, isConfirmed, judgeDayChange, relayKey, retryRead, writeRelayUrls } from '@/lib/dayRules';
import { getEntryTombstones, entryAddress } from '@/lib/entryTombstones';
import { type RelayReqClient, queryForWrite } from '@/lib/relayQuery';
import { type SendResult, sendToRelay } from '@/lib/relaySend';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Waits after the first send, then after each retry. The last one repeats. */
export const RETRY_DELAYS_MS = [30 * SECOND, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE];
const READ_TIMEOUT_MS = 4000;
/** Another tab or a running save has the day: look again after this long. */
const BUSY_DELAY_MS = 5 * SECOND;
/** Without cross-tab locks, a change being signed this long ago is over. */
const STARTING_LIMIT_MS = 2 * MINUTE;

/**
 * Send to all these relays at once. `onAccepted` runs for each relay that takes
 * it. A deletion is also copied to the relays that get deletions only, once the
 * first relay has accepted it; those never count.
 */
export function sendDayChange(
  event: NostrEvent,
  urls: string[],
  list: RelayMetadata,
  { signal, copied = false, onAccepted }: { signal: AbortSignal; copied?: boolean; onAccepted: (relay: string) => void }
): Promise<SendResult[]> {
  let isCopied = copied;
  const copies: Promise<unknown>[] = [];
  const sends = urls.map(async (url) => {
    const result = await sendToRelay(url, event, { signal });
    if (result.status === 'accepted') {
      onAccepted(relayKey(url));
      if (event.kind === 5 && !isCopied) {
        isCopied = true;
        copies.push(...(list.deletionRelays ?? []).map((relay) => sendToRelay(relay, event, { signal })));
      }
    }
    return result;
  });
  return Promise.all(sends).then(async (results) => {
    await Promise.all(copies);
    return results;
  });
}

export interface DaySenderDeps {
  client: RelayReqClient;
  pubkey: string;
  relayList: () => Promise<RelayMetadata>;
  /** Whether this is still the signed-in account. */
  isActive: () => boolean;
  /** A day was replaced or stopped by another device. */
  onChangedElsewhere: (dateString: string) => void;
}

/** One try for one day. Returns false when something else has the day. */
export async function retryDay(
  { client, pubkey, relayList, isActive, onChangedElsewhere }: DaySenderDeps,
  dateString: string,
  signal: AbortSignal
): Promise<boolean> {
  const list = await relayList();
  const unlock = await lockDay(pubkey, dateString, { wait: false });
  if (!unlock) return false;
  const own = trackDaySend(pubkey, dateString);
  const stop = AbortSignal.any([signal, own.signal]);
  try {
    // Nobody else has the day, so a change that is still "being signed" was
    // cut off, by a reload for example.
    const { starting } = getDayRecord(pubkey, dateString) ?? {};
    if (starting) {
      if (!locksOtherTabs() && Date.now() - starting.at < STARTING_LIMIT_MS) return false;
      failDayChange(pubkey, dateString, starting.kind);
    }

    const current = () => {
      const record = getDayRecord(pubkey, dateString);
      return record ? changeToSend(record) : undefined;
    };
    const change = current();
    if (!change || stop.aborted || !isActive()) return true;
    const { event } = change;
    if (isConfirmed(change.accepted, list)) {
      removeDayChange(pubkey, dateString, event.id);
      return true;
    }

    const { relays, isEnough } = retryRead(list);
    let events: NostrEvent[];
    try {
      events = await queryForWrite(client, relays, dayFilters(pubkey, dateString), {
        timeoutMs: READ_TIMEOUT_MS,
        signal: stop,
        requiredAnswers: list.requiredAnswers,
        isEnough,
      });
    } catch {
      // Too few relays answered, so we don't know: send nothing.
      if (!stop.aborted) delayDayChange(pubkey, dateString, event.id);
      return true;
    }
    if (stop.aborted || !isActive() || current()?.event.id !== event.id) return true;

    const verdict = judgeDayChange(change, events, dateString);
    const deletedHere = getEntryTombstones()[entryAddress(pubkey, dateString)] ?? -Infinity;
    if (verdict.action === 'drop' || (change.kind !== 'deletion' && deletedHere >= event.created_at)) {
      removeDayChange(pubkey, dateString, event.id);
      onChangedElsewhere(dateString);
      return true;
    }
    if (verdict.action === 'stop') {
      stopDayChange(pubkey, dateString, event.id, verdict.other);
      onChangedElsewhere(dateString);
      return true;
    }

    delayDayChange(pubkey, dateString, event.id);
    await sendDayChange(
      event,
      writeRelayUrls(list).filter((url) => !change.accepted.includes(relayKey(url))),
      list,
      {
        signal: stop,
        copied: change.accepted.length > 0,
        onAccepted: (relay) =>
          acceptDayChange(pubkey, dateString, event.id, relay, (accepted) => isConfirmed(accepted, list)),
      }
    );
    return true;
  } finally {
    own.done();
    unlock();
  }
}

/** When to try this day next (ms), or undefined when nothing is waiting. */
function dueAt(record: DayRecord, soonSince: number): number | undefined {
  const change = changeToSend(record);
  const lastTry = record.starting?.at ?? change?.lastTry;
  if (lastTry === undefined) return undefined;
  const delay =
    record.starting || lastTry < soonSince
      ? RETRY_DELAYS_MS[0]
      : RETRY_DELAYS_MS[Math.min(change!.attempts, RETRY_DELAYS_MS.length - 1)];
  return lastTry + delay;
}

/** Keep trying while the page is open. Returns how to stop. */
export function startDaySender(deps: DaySenderDeps): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  // Anything last tried before this is tried soon: the page just loaded, or
  // the connection just came back.
  let soonSince = Date.now();

  const schedule = (atLeast = 0) => {
    clearTimeout(timer);
    if (running || controller.signal.aborted) return;
    const due = getDayRecords(deps.pubkey).flatMap((record) => dueAt(record, soonSince) ?? []);
    if (due.length > 0) timer = setTimeout(run, Math.max(atLeast, Math.min(...due) - Date.now()));
  };
  const run = async () => {
    running = true;
    let busy = false;
    for (const record of getDayRecords(deps.pubkey)) {
      if (controller.signal.aborted) break;
      const due = dueAt(record, soonSince);
      if (due === undefined || due > Date.now()) continue;
      try {
        if (!(await retryDay(deps, record.dateString, controller.signal))) busy = true;
      } catch {
        busy = true; // the relay list isn't known yet, or the account changed
      }
    }
    running = false;
    schedule(busy ? BUSY_DELAY_MS : SECOND);
  };
  const onOnline = () => {
    soonSince = Date.now();
    schedule();
  };

  const unsubscribe = subscribeDayOutbox(() => schedule());
  window.addEventListener('online', onOnline);
  schedule();
  return () => {
    controller.abort();
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('online', onOnline);
  };
}
