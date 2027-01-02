// @vitest-environment node
/**
 * Real sockets against stand-in relays on this computer. The control cases send
 * through the app's pool: there the same relay does get the event late, so
 * these tests would notice if the short connections did that too.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NPool, NRelay1, type NostrEvent } from '@nostrify/nostrify';
import { WebSocket as WsClient, WebSocketServer } from 'ws';
import { localRelaysOnly } from '@/test/localRelaysOnly';
import { createServer, type Server } from 'node:http';
import { sendToRelay } from './relaySend';

const EVENT = { id: 'e'.repeat(64), pubkey: 'a'.repeat(64), kind: 36669, created_at: 1, content: '', tags: [], sig: 's' } as NostrEvent;
const TIMEOUT = 250;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Answer = 'ok' | 'duplicate' | 'no' | 'silent' | 'hang up';
interface Relay { url: string; port: number; got: string[]; stop: () => Promise<void> }
const running: Relay[] = [];

async function relay({ answer = 'ok', connectDelay = 0, port = 0 }: { answer?: Answer; connectDelay?: number; port?: number } = {}): Promise<Relay> {
  const http: Server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    setTimeout(() => {
      if (!socket.destroyed) wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
    }, connectDelay);
  });
  const got: string[] = [];
  wss.on('connection', (ws: WsClient) => {
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const [type, event] = JSON.parse(String(raw));
      if (type !== 'EVENT') return;
      got.push(event.id);
      if (answer === 'hang up') ws.terminate();
      if (answer === 'ok') ws.send(JSON.stringify(['OK', event.id, true, '']));
      if (answer === 'duplicate') ws.send(JSON.stringify(['OK', event.id, false, 'duplicate: have it']));
      if (answer === 'no') ws.send(JSON.stringify(['OK', event.id, false, 'blocked: no']));
    });
  });
  await new Promise<void>((resolve) => http.listen(port, '127.0.0.1', resolve));
  const address = http.address() as { port: number };
  const it: Relay = {
    url: `ws://127.0.0.1:${address.port}`, port: address.port, got,
    stop: async () => {
      wss.clients.forEach((ws) => ws.terminate());
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
  running.push(it);
  return it;
}

const realWebSocket = globalThis.WebSocket;
// Node's own client sends no close event when a connection is refused, so the
// pool would never reconnect and the control would prove nothing.
beforeAll(() => { globalThis.WebSocket = localRelaysOnly(WsClient as unknown as typeof WebSocket); });
afterAll(() => { globalThis.WebSocket = realWebSocket; });
afterEach(async () => { await Promise.all(running.splice(0).map((r) => r.stop().catch(() => {}))); });

const send = (url: string, signal?: AbortSignal) => sendToRelay(url, EVENT, { timeoutMs: TIMEOUT, signal });
const pool = () =>
  new NPool({ open: (url) => new NRelay1(url), reqRouter: () => new Map(), eventRouter: () => [] });

describe('what became of an event', () => {
  it.each<[Answer, object]>([
    ['ok', { status: 'accepted' }],
    ['duplicate', { status: 'accepted' }],
    ['no', { status: 'refused', reason: 'blocked: no' }],
    ['silent', { status: 'unanswered' }],
    ['hang up', { status: 'unanswered' }],
  ])('a relay that answers: %s', async (answer, expected) => {
    const r = await relay({ answer });
    expect(await send(r.url)).toEqual(expected);
    expect(r.got).toEqual([EVENT.id]);
  });

  it('a relay that is down, and an address that makes no sense, were never sent it', async () => {
    const r = await relay();
    await r.stop();
    expect(await send(r.url)).toEqual({ status: 'unreached' });
    expect(await send('not a relay')).toEqual({ status: 'unreached' });
  });

  it('stops when told to', async () => {
    const r = await relay({ answer: 'silent' });
    const controller = new AbortController();
    const result = sendToRelay(r.url, EVENT, { timeoutMs: 5000, signal: controller.signal });
    await expect.poll(() => r.got.length).toBe(1);
    controller.abort();
    expect(await result).toEqual({ status: 'unanswered' });
    expect(await send(r.url, controller.signal)).toEqual({ status: 'unreached' });
    expect(r.got).toHaveLength(1);
  });
});

describe('nothing arrives after the send has ended', () => {
  const viaPool = async (p: NPool, url: string) => {
    await expect(p.event(EVENT, { relays: [url], signal: AbortSignal.timeout(TIMEOUT) })).rejects.toThrow();
  };
  const direct = async (_: NPool, url: string) => {
    expect(await send(url)).toEqual({ status: 'unreached' });
  };

  it.each([['the pool (control)', viaPool, 1], ['a short connection', direct, 0]] as const)(
    'a relay that takes longer than that to connect: %s',
    async (_name, sendVia, late) => {
      const r = await relay({ connectDelay: TIMEOUT * 2 });
      const p = pool();
      await sendVia(p, r.url);
      expect(r.got).toEqual([]);
      await wait(TIMEOUT * 3);
      expect(r.got).toHaveLength(late);
      void p.close();
    }
  );

  it.each([['the pool (control)', viaPool, 1], ['a short connection', direct, 0]] as const)(
    'a relay that drops during an open read and comes back: %s',
    async (_name, sendVia, late) => {
      const first = await relay();
      const p = pool();
      const reading = new AbortController();
      const read = (async () => {
        for await (const _ of p.req([{ kinds: [1] }], { relays: [first.url], signal: reading.signal }));
      })().catch(() => {});
      await wait(100);
      await first.stop();
      await wait(100); // the page has noticed
      await sendVia(p, first.url);
      const second = await relay({ port: first.port });
      await wait(3500); // the pool reconnects after 1 to 3 seconds
      expect(second.got).toHaveLength(late);
      reading.abort();
      await read;
      void p.close();
    },
    10_000
  );
});
