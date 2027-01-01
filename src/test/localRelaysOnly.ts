/** Hosts a test may open a WebSocket to. */
const LOCAL = ['127.0.0.1', 'localhost'];

/**
 * A WebSocket that only connects to this computer. Tests use stand-in relays:
 * a made-up event must never reach a real one.
 */
export function localRelaysOnly(Socket: typeof WebSocket): typeof WebSocket {
  return class extends Socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const { hostname } = new URL(url);
      if (!LOCAL.includes(hostname)) throw new Error(`Tests must not connect to ${hostname}`);
      super(url, protocols);
    }
  };
}
