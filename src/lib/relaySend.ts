import type { NostrEvent } from '@nostrify/nostrify';

/**
 * Send one event to one relay over its own short connection.
 *
 * Journal saves and deletions don't use the pool: it queues an event for a
 * relay that isn't connected, and aborting only stops the waiting. The event
 * can then go out minutes later, after a newer version was saved. Here nothing
 * is queued and nothing reconnects, so once this has settled the event can no
 * longer leave this page.
 */

/** How long one relay gets to connect and answer. */
export const SEND_TIMEOUT_MS = 5000;

export type SendResult =
  | { status: 'accepted' }
  /** The relay said no: it doesn't have the event. */
  | { status: 'refused'; reason: string }
  /** It never connected, so the event was never sent. */
  | { status: 'unreached' }
  /** The event was sent, but no answer came: the relay may or may not have it. */
  | { status: 'unanswered' };

export function sendToRelay(
  url: string,
  event: NostrEvent,
  { signal, timeoutMs = SEND_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<SendResult> {
  if (signal?.aborted) return Promise.resolve({ status: 'unreached' });

  return new Promise((resolve) => {
    let socket: WebSocket | undefined;
    let sent = false;
    let settled = false;

    const settle = (result: SendResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
      try {
        socket?.close();
      } catch {
        // Already closed.
      }
      resolve(result);
    };
    const giveUp = () => settle({ status: sent ? 'unanswered' : 'unreached' });
    const timer = setTimeout(giveUp, timeoutMs);
    signal?.addEventListener('abort', giveUp, { once: true });

    try {
      socket = new WebSocket(url);
    } catch {
      giveUp(); // not a usable address
      return;
    }
    socket.onopen = () => {
      if (settled) return;
      sent = true;
      socket!.send(JSON.stringify(['EVENT', event]));
    };
    socket.onmessage = ({ data }) => {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (!Array.isArray(message) || message[0] !== 'OK' || message[1] !== event.id) return;
      const reason = typeof message[3] === 'string' ? message[3] : '';
      // "duplicate:" means it already has this event, whatever the flag says.
      settle(
        message[2] === true || reason.startsWith('duplicate:')
          ? { status: 'accepted' }
          : { status: 'refused', reason }
      );
    };
    socket.onerror = giveUp;
    socket.onclose = giveUp;
  });
}
