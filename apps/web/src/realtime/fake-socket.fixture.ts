import type { StreamSocket } from './stream-driver';

type Listener = (event: { readonly data?: unknown }) => void;

/** A WebSocket double for the stream driver: the test fires open / message / close by hand. */
export class FakeSocket implements StreamSocket {
  closed = false;
  #listeners: readonly { readonly type: string; readonly listener: Listener }[] = [];

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: Listener): void {
    this.#listeners = [...this.#listeners, { type, listener }];
  }

  removeEventListener(type: string, listener: Listener): void {
    this.#listeners = this.#listeners.filter((l) => l.type !== type || l.listener !== listener);
  }

  sent: readonly string[] = [];

  close(): void {
    this.closed = true;
  }

  send(data: string): void {
    this.sent = [...this.sent, data];
  }

  fire(type: 'open' | 'close' | 'message', data?: unknown): void {
    for (const l of this.#listeners.filter((x) => x.type === type)) l.listener({ data });
  }

  /** How many driver listeners are still attached. */
  listening(): number {
    return this.#listeners.length;
  }
}

/** openSocket for the driver / hooks that remembers every socket it made. */
export const socketFactory = () => {
  let sockets: readonly FakeSocket[] = [];
  const openSocket = (url: string): FakeSocket => {
    const socket = new FakeSocket(url);
    sockets = [...sockets, socket];
    return socket;
  };
  return { openSocket, sockets: () => sockets };
};
