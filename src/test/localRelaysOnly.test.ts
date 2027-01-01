import { expect, it } from 'vitest';
import { NRelay1 } from '@nostrify/nostrify';

// Names that never resolve (RFC 2606), so that nothing is contacted even when
// the block is broken. It goes by host name, so a real relay is no different.
const OUTSIDE = [
  'wss://relay.invalid',
  'wss://relay.invalid:443/path',
  'ws://localhost.invalid',
  'ws://127.0.0.1.invalid',
  'wss://127.0.0.1@relay.invalid',
];

it.each(OUTSIDE)('no test can connect to %s', (url) => {
  for (const Socket of [WebSocket, window.WebSocket, globalThis.WebSocket]) {
    expect(() => new Socket(url)).toThrow(/must not connect to/);
    expect(() => new Socket(new URL(url))).toThrow(/must not connect to/);
  }
});

it("neither can the app's relay client", () => {
  expect(() => new NRelay1('wss://relay.invalid')).toThrow('Tests must not connect to relay.invalid');
});

it.each(['ws://127.0.0.1:9', 'ws://localhost:9'])('stand-ins on this computer are allowed: %s', (url) => {
  const socket = new WebSocket(url);
  socket.onerror = () => {};
  socket.close();
});
