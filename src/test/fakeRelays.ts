import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { matchFilters } from 'nostr-tools';
import type { SendResult } from '@/lib/relaySend';

/**
 * In-memory relays that rank events as real ones do: one entry per day, the
 * newest date wins, and a deletion removes every version dated at or before it.
 */
export type RelayMode =
  | 'ok'
  /** Takes no event, but answers reads. */
  | 'refuses'
  /** Can't be reached. */
  | 'down'
  /** Takes events, but its answer never arrives. Doesn't answer reads. */
  | 'silent'
  /** Is sent the event and loses it, without an answer. Doesn't answer reads. */
  | 'loses it';

const dayOf = (e: NostrEvent) => e.tags.find(([name]) => name === 'd')?.[1];

export class FakeRelays {
  modes: Record<string, RelayMode> = {};
  stored: Record<string, NostrEvent[]> = {};
  /** Everything that was sent, also when it wasn't kept. */
  sent: { url: string; id: string; content: string }[] = [];
  reads: string[] = [];
  /** Runs before a read is answered. */
  onRead?: (url: string) => void | Promise<void>;
  /** Runs when an event arrives, before it is answered. */
  onSend?: (url: string, event: NostrEvent) => void | Promise<void>;

  constructor(readonly urls: string[]) {}

  mode = (url: string) => this.modes[url] ?? 'ok';

  private answersReads = (url: string) => ['ok', 'refuses'].includes(this.mode(url));

  put(url: string, event: NostrEvent): void {
    const all = this.stored[url] ?? [];
    const deletedAt = Math.max(-1, ...all.filter((e) => e.kind === 5).map((e) => e.created_at));
    if (event.kind === 5) {
      this.stored[url] = [...all.filter((e) => e.kind === 5 || e.created_at > event.created_at), event];
      return;
    }
    if (event.created_at <= deletedAt) return;
    const same = all.find((e) => e.kind === event.kind && dayOf(e) === dayOf(event));
    if (same && same.created_at >= event.created_at) return;
    this.stored[url] = [...all.filter((e) => e !== same), event];
  }

  /** What each relay serves for the day: an entry's id, or nothing. */
  serving(): (string | undefined)[] {
    return this.urls.map((url) => this.stored[url]?.find((e) => e.kind === 36669)?.id);
  }

  private find(url: string, filters: NostrFilter[]): NostrEvent[] {
    return (this.stored[url] ?? []).filter((e) => matchFilters(filters as Parameters<typeof matchFilters>[0], e));
  }

  /** Stands in for `sendToRelay`. */
  send = async (url: string, event: NostrEvent, opts: { signal?: AbortSignal } = {}): Promise<SendResult> => {
    const mode = this.mode(url);
    if (mode === 'down' || opts.signal?.aborted) return { status: 'unreached' };
    this.sent.push({ url, id: event.id, content: event.content });
    await this.onSend?.(url, event);
    if (mode === 'refuses') return { status: 'refused', reason: 'blocked' };
    if (mode !== 'loses it') this.put(url, event);
    return mode === 'ok' ? { status: 'accepted' } : { status: 'unanswered' };
  };

  /** Stands in for the pool. */
  nostr = {
    query: async (filters: NostrFilter[]): Promise<NostrEvent[]> => {
      const found = this.urls.filter(this.answersReads).flatMap((url) => this.find(url, filters));
      return [...new Map(found.map((e) => [e.id, e])).values()];
    },
    req: async function* (this: FakeRelays, filters: NostrFilter[], opts?: { relays?: string[] }) {
      const url = opts!.relays![0];
      this.reads.push(url);
      await this.onRead?.(url);
      if (!this.answersReads(url)) throw new Error('no answer');
      for (const event of this.find(url, filters)) yield ['EVENT', 's', event] as ['EVENT', string, NostrEvent];
      yield ['EOSE', 's'] as ['EOSE', string];
    }.bind(this),
    event: async () => {},
  };
}
