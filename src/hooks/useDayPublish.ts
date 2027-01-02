import { useCallback } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';

import { useCurrentUser } from '@/hooks/useCurrentUser';
import { signWithTimeout, withClientTag } from '@/hooks/useNostrPublish';
import { useAssertStillActive, useRelayListGate } from '@/hooks/useRelayListGate';
import { lockDay, stopDaySends, trackDaySend } from '@/lib/dayLock';
import {
  type ChangeKind,
  type NewDayChange,
  acceptDayChange,
  addDayChange,
  failDayChange,
  getDayRecord,
  startDayChange,
} from '@/lib/dayOutbox';
import { NoWriteRelaysError, isConfirmed, writeRelayUrls } from '@/lib/dayRules';
import { sendDayChange } from '@/lib/daySender';

/**
 * How far a save or deletion got:
 * - `confirmed`: enough relays have it.
 * - `waiting`: some relay has it, but not enough. It keeps being sent.
 * - `unknown`: it was sent, but no relay answered. It keeps being sent.
 */
export type SendStatus = 'confirmed' | 'waiting' | 'unknown';

export interface PublishedDay {
  event: NostrEvent;
  status: SendStatus;
  /** An older public version may still be visible while it isn't confirmed. */
  wasPublic: boolean;
}

/** The right to change one day. End it with one of the two, once. */
export interface DayClaim {
  /** Nothing is being sent any more. */
  release: () => void;
  /** The change failed for certain. `id` is unset when it was never signed. */
  fail: (id?: string) => void;
}

/**
 * Start a save or deletion of a day: stop what is being sent, take the day's
 * lock, and put on record what the person wants. That comes before every check,
 * so that whatever fails next, an older public version is no longer sent once
 * someone tried to delete it or make it private.
 */
export async function claimDay(pubkey: string, dateString: string, kind: ChangeKind): Promise<DayClaim> {
  stopDaySends(pubkey, dateString);
  startDayChange(pubkey, dateString, kind);
  let unlock: () => void;
  try {
    unlock = await lockDay(pubkey, dateString);
  } catch (error) {
    failDayChange(pubkey, dateString, kind);
    throw error;
  }
  // Again: another tab that had the day may have cleared it.
  startDayChange(pubkey, dateString, kind);
  return {
    release: unlock,
    fail: (id) => {
      failDayChange(pubkey, dateString, kind, id);
      unlock();
    },
  };
}

export interface DayPublishInput extends Omit<NewDayChange, 'event'> {
  dateString: string;
  /** Builds what to sign (encrypting it if needed). */
  build: () => Promise<Pick<NostrEvent, 'kind' | 'content' | 'tags' | 'created_at'>>;
  /** An existing version signed again: don't even add this site's client tag. */
  keepTags?: boolean;
  /** Runs once it is signed, before it is sent. */
  onSigned?: () => void;
  /** From `claimDay`. Ended here, once nothing is being sent any more. */
  claim: DayClaim;
}

/**
 * Publish a save or deletion of a day and keep a record of it until enough
 * relays have it. Resolves as soon as that's known, at the latest when every
 * relay has had its time; the other sends still finish. Throws, with nothing
 * kept, when no relay can have it: an error before sending, or an
 * `AggregateError` with every relay's reason.
 */
export function useDayPublish(): (input: DayPublishInput) => Promise<PublishedDay> {
  const { user } = useCurrentUser();
  const waitForRelayList = useRelayListGate();
  const assertStillActive = useAssertStillActive();

  return useCallback(
    async ({ dateString, build, keepTags, onSigned, claim, ...change }) => {
      let event: NostrEvent | undefined;
      try {
        if (!user) throw new Error('User is not logged in');
        const { pubkey, signer } = user;
        const list = await waitForRelayList(pubkey);
        const urls = writeRelayUrls(list);
        if (urls.length === 0) throw new NoWriteRelaysError();

        const unsigned = await build();
        event = await signWithTimeout(signer, keepTags ? unsigned : { ...unsigned, tags: withClientTag(unsigned.tags) });
        // Not if another account became active while signing.
        assertStillActive(pubkey);
        const signed = event;
        addDayChange(pubkey, dateString, { ...change, event: signed });
        onSigned?.();
        const wasPublic = !!getDayRecord(pubkey, dateString)?.changes.at(-1)?.mayBePublic;

        return await new Promise<PublishedDay>((resolve, reject) => {
          const { signal, done } = trackDaySend(pubkey, dateString);
          const accepted: string[] = [];
          sendDayChange(signed, urls, list, {
            signal,
            onAccepted: (relay) => {
              accepted.push(relay);
              acceptDayChange(pubkey, dateString, signed.id, relay, (relays) => isConfirmed(relays, list));
              if (isConfirmed(accepted, list)) resolve({ event: signed, status: 'confirmed', wasPublic });
            },
          }).then((results) => {
            done();
            if (accepted.length > 0 || results.some(({ status }) => status === 'unanswered')) {
              claim.release();
              resolve({ event: signed, status: accepted.length > 0 ? 'waiting' : 'unknown', wasPublic });
              return;
            }
            const reasons = results.flatMap((result) => (result.status === 'refused' ? [result.reason] : []));
            reject(
              new AggregateError(
                [...reasons, 'no connection'].map((reason) => new Error(reason)),
                'No relay accepted it'
              )
            );
          });
        });
      } catch (error) {
        claim.fail(event?.id);
        // Also in production: the reason is recorded nowhere else.
        console.error('Failed to publish a day:', error, ...(error instanceof AggregateError ? error.errors : []));
        throw error;
      }
    },
    [user, waitForRelayList, assertStillActive]
  );
}
