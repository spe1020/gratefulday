import { useNostr } from "@nostrify/react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";

import { useCurrentUser } from "./useCurrentUser";
import { useAssertStillActive, useRelayListGate } from "./useRelayListGate";

import { copyDeletion } from "@/lib/copyDeletion";

import type { NostrEvent, NostrSigner } from "@nostrify/nostrify";

const SIGN_TIMEOUT_MS = 20_000;

export class SignerTimeoutError extends Error {
  constructor() {
    super("Your signer did not respond in time");
    this.name = "SignerTimeoutError";
  }
}

/**
 * Sign with a hard timeout. NIP-46 bunker signers round-trip over relays and
 * can hang indefinitely; without a bound the save never settles and the user
 * gets no error at all.
 */
export async function signWithTimeout(
  signer: NostrSigner,
  event: Parameters<NostrSigner["signEvent"]>[0]
): Promise<NostrEvent> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      signer.signEvent(event),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SignerTimeoutError()), SIGN_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every event this site publishes names it, unless it already names a client. */
export function withClientTag(tags: string[][]): string[][] {
  const isNamed = location.protocol !== "https:" || tags.some(([name]) => name === "client");
  return isNamed ? tags : [...tags, ["client", location.hostname]];
}

export function useNostrPublish(): UseMutationResult<NostrEvent> {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const waitForRelayList = useRelayListGate();
  const assertStillActive = useAssertStillActive();

  return useMutation({
    mutationFn: async (t: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>) => {
      if (user) {
        // Never publish for an account before its own relay list is known:
        // until then the relays in effect may not be the ones it chose.
        const relayList = await waitForRelayList(user.pubkey);

        const event = await signWithTimeout(user.signer, {
          kind: t.kind,
          content: t.content ?? "",
          tags: withClientTag(t.tags ?? []),
          created_at: t.created_at ?? Math.floor(Date.now() / 1000),
        });

        // Signing can take seconds. If another account became active
        // meanwhile, the pool would route this event to that account's
        // relays: refuse instead (fail closed, nothing is sent).
        assertStillActive(user.pubkey);

        await nostr.event(event, { signal: AbortSignal.timeout(5000) });
        copyDeletion(nostr, event, relayList);
        return event;
      } else {
        throw new Error("User is not logged in");
      }
    },
    onError: (error) => {
      // Deliberately not gated behind DEV: a publish failure is diagnostic
      // information, and hiding it in production leaves a user staring at
      // "failed to save" with the reason recorded nowhere.
      console.error("Failed to publish event:", error);
      if (error instanceof AggregateError) {
        // Promise.any collects one reason per relay; without this only the
        // opaque "All promises were rejected" is visible.
        console.error("Relay rejections:", error.errors);
      }
    },
    onSuccess: (data) => {
      console.log("Event published successfully:", data);
    },
  });
}
