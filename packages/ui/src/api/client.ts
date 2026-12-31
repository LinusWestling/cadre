import {
  type AppInfo,
  type ClientRole,
  type EventMap,
  type EventTopic,
  type MethodName,
  type MethodParams,
  type MethodResult,
  PROTOCOL_VERSION,
  type RpcError,
  type ServerFrame,
  WS_PATH,
} from '@aieditor/shared';

export type ConnState = 'connecting' | 'open' | 'unauthorized' | 'offline';

export class ApiError extends Error {
  readonly code: RpcError['code'];
  readonly data: unknown;
  constructor(e: RpcError) {
    super(e.message);
    this.code = e.code;
    this.data = e.data;
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Listener = (data: never) => void;

/** A socket that has not welcomed us by then is dead: replace it. */
export const HANDSHAKE_TIMEOUT_MS = 8000;
/** When the window is back on screen or the network returned, the socket has this long to answer. */
export const WAKE_PING_TIMEOUT_MS = 4000;

/**
 * Typed client for the daemon WebSocket, for the desktop window (the iPhone app has its own, in cadrePhone).
 * Reconnects with backoff, re-subscribes topics, and rejects in-flight calls on disconnect.
 */
export class ApiClient {
  state: ConnState = 'connecting';
  role: ClientRole | null = null;
  app: AppInfo | null = null;

  #ws: WebSocket | null = null;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #listeners = new Map<EventTopic, Set<Listener>>();
  #stateListeners = new Set<() => void>();
  #retry = 0;
  #token: string | null;
  #closed = false;
  #startedAt = 0;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #handshake: ReturnType<typeof setTimeout> | undefined;
  #probeTimer: ReturnType<typeof setTimeout> | undefined;
  /** The subscription may have changed; sent once at the end of the tick, before the calls made in it. */
  #resubscribe = false;
  /** The subscription this socket has, as JSON. */
  #subscribed = '';
  /** Requests that wait for the subscription. */
  #outbox: string[] = [];
  /** Close code + reason of the last disconnect (4400: the daemon speaks another protocol). */
  lastClose: { code: number; reason: string } | null = null;

  constructor(token: string | null) {
    this.#token = token;
  }

  connect(): void {
    this.#closed = false;
    if (this.#ws && this.#ws.readyState <= WebSocket.OPEN) return;
    const ws = this.#open();
    ws.onopen = () =>
      ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: this.#token ?? undefined }));
    this.#adopt(ws);
    this.#handshake = setTimeout(() => this.#abandon(true), HANDSHAKE_TIMEOUT_MS);
  }

  /** "Try again": replace whatever socket there is, however alive it looks, without waiting for backoff. */
  retry(): void {
    this.#restart();
  }

  /** The window is back in the foreground or the network returned: reconnect now, or prove the socket works. */
  wake(): void {
    if (this.#closed || this.state === 'unauthorized') return;
    if (this.state === 'open') this.#probe(WAKE_PING_TIMEOUT_MS);
    // An attempt that just started may still succeed; an older one was likely frozen with the computer.
    else if (this.state === 'offline' || Date.now() - this.#startedAt > 3000) this.#restart();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#retryTimer);
    this.#abandon(false);
  }

  #open(): WebSocket {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${WS_PATH}`);
    this.#ws = ws;
    this.#startedAt = Date.now();
    this.#setState('connecting');
    return ws;
  }

  #adopt(ws: WebSocket): void {
    ws.onmessage = (ev) => this.#onFrame(JSON.parse(String(ev.data)) as ServerFrame);
    ws.onclose = (ev) => this.#drop(ws, ev.code, ev.reason, true);
  }

  /** Give up on the current socket now: a dead one may take minutes to report its own close. */
  #abandon(reconnect: boolean): void {
    const ws = this.#ws;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    this.#drop(ws, 1006, 'connection lost', reconnect);
  }

  #restart(): void {
    clearTimeout(this.#retryTimer);
    this.#retry = 0;
    this.#abandon(false);
    this.connect();
  }

  #drop(ws: WebSocket, code: number, reason: string, reconnect: boolean): void {
    if (this.#ws !== ws) return;
    this.#ws = null;
    this.#stopTimers();
    this.lastClose = { code, reason };
    this.#outbox = [];
    for (const p of this.#pending.values()) p.reject(new Error('disconnected'));
    this.#pending.clear();

    // "hello timeout" shares 4401 with a refused token, but only says our hello was late.
    if (code === 4401 && reason !== 'hello timeout') {
      this.#setState('unauthorized');
      return;
    }
    this.#setState('offline');
    if (!reconnect || this.#closed) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(() => this.connect(), Math.min(10_000, 400 * 2 ** this.#retry++));
  }

  /** Ask for any answer; silence means the socket is dead. */
  #probe(timeoutMs: number): void {
    if (this.state !== 'open' || !this.#ws) return;
    clearTimeout(this.#probeTimer);
    this.#probeTimer = setTimeout(() => this.#abandon(true), timeoutMs);
    this.#ws.send(JSON.stringify({ type: 'req', id: this.#nextId++, method: 'app.info', params: {} }));
  }

  #stopTimers(): void {
    clearTimeout(this.#handshake);
    clearTimeout(this.#probeTimer);
  }

  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    if (this.state !== 'open') return Promise.reject(new Error('not connected'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#outbox.push(JSON.stringify({ type: 'req', id, method, params }));
      if (!this.#resubscribe) this.#flush();
    });
  }

  on<T extends EventTopic>(topic: T, cb: (data: EventMap[T]) => void): () => void {
    let set = this.#listeners.get(topic);
    if (!set) {
      set = new Set();
      this.#listeners.set(topic, set);
      this.#subscriptionChanged();
    }
    set.add(cb as Listener);
    return () => {
      set.delete(cb as Listener);
    };
  }

  onState(cb: () => void): () => void {
    this.#stateListeners.add(cb);
    return () => this.#stateListeners.delete(cb);
  }

  #onFrame(f: ServerFrame): void {
    clearTimeout(this.#probeTimer);
    if (f.type === 'welcome') {
      this.#stopTimers();
      this.role = f.role;
      this.app = f.app;
      this.#retry = 0;
      this.#subscribed = '';
      // Before anyone hears of the connection: what they load must not be sent before the subscription.
      this.#subscriptionChanged();
      this.#setState('open');
    } else if (f.type === 'res') {
      const p = this.#pending.get(f.id);
      if (!p) return;
      this.#pending.delete(f.id);
      if (f.ok) p.resolve(f.result);
      else p.reject(new ApiError(f.error));
    } else if (f.type === 'event') {
      for (const cb of this.#listeners.get(f.topic) ?? []) (cb as (d: unknown) => void)(f.data);
    }
  }

  #subscriptionChanged(): void {
    if (this.#resubscribe) return;
    this.#resubscribe = true;
    queueMicrotask(() => {
      this.#resubscribe = false;
      this.#flush();
    });
  }

  /** Send what waits: the subscription when it changed, then the calls. */
  #flush(): void {
    const ws = this.#ws;
    if (this.state !== 'open' || !ws) return;
    const params: MethodParams<'events.subscribe'> = { topics: [...this.#listeners.keys()] };
    const subscription = JSON.stringify(params);
    if (subscription !== this.#subscribed) {
      this.#subscribed = subscription;
      ws.send(JSON.stringify({ type: 'req', id: this.#nextId++, method: 'events.subscribe', params }));
    }
    for (const frame of this.#outbox.splice(0)) ws.send(frame);
  }

  #setState(s: ConnState): void {
    this.state = s;
    for (const cb of this.#stateListeners) cb();
  }
}

/** True when this window holds a desktop token (Electron launch or `npm run dev`). */
export function hasDesktopToken(): boolean {
  return readToken() !== null;
}

/**
 * The desktop token, in order:
 * 1. `#token=…` in the URL (Electron desktop launch). Moved to sessionStorage and stripped from the URL.
 * 2. sessionStorage (reload of the same desktop window).
 * 3. `<meta name="dev-token">` (npm run dev only).
 * Null: not the desktop window.
 */
export function readToken(): string | null {
  const key = 'desktopToken';
  const m = /(?:^#|&)token=([^&]+)/.exec(location.hash);
  if (m?.[1]) {
    sessionStorage.setItem(key, decodeURIComponent(m[1]));
    history.replaceState(null, '', location.pathname + location.search);
  }
  return (
    sessionStorage.getItem(key) ??
    document.querySelector<HTMLMetaElement>('meta[name="dev-token"]')?.content ??
    null
  );
}
