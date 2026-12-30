import {
  type AppInfo,
  type ClientRole,
  type EventMap,
  type EventTopic,
  type MethodName,
  type MethodParams,
  type MethodResult,
  PROTOCOL_VERSION,
  REQUEST_PART_CHARS,
  type RpcError,
  type ServerFrame,
  WS_PATH,
} from '@aieditor/shared';

/** `paused`: a phone closed its connection because the app is not on screen. Not an outage. */
export type ConnState = 'connecting' | 'open' | 'unauthorized' | 'offline' | 'paused';

/** Where a paired phone keeps its device token (its own storage: the installed iOS app is separate). */
export const DEVICE_TOKEN_KEY = 'deviceToken';

export interface PairingProgress {
  /** The daemon accepted the code; compare these words with the computer. */
  onWords(words: string[], expiresAt: string, hostname?: string): void;
}

export class ApiError extends Error {
  readonly code: RpcError['code'];
  readonly data: unknown;
  constructor(e: RpcError) {
    super(e.message);
    this.code = e.code;
    this.data = e.data;
  }
}

/** The app left the screen before the answer came. Nobody did anything wrong: do not show it as an error. */
export class PausedError extends Error {
  constructor() {
    super('paused while the app was not open');
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Listener = (data: never) => void;

/** A socket that has not welcomed us by then is dead: replace it. */
export const HANDSHAKE_TIMEOUT_MS = 8000;
/** A paired phone checks this often that its socket still answers (a lost network sends no close). */
export const PING_EVERY_MS = 20_000;
export const PING_TIMEOUT_MS = 12_000;
/** The same check when the app returns to the foreground: someone is waiting. */
export const WAKE_PING_TIMEOUT_MS = 4000;
/** A phone that leaves the screen waits at most this long for answers before it closes the socket. */
export const PAUSE_GRACE_MS = 5000;
/** `events.subscribe` takes at most this many sessions. */
const MAX_FOLLOWED = 64;
/** The daemon must refuse a device token this many times in a row before we call it unpaired. */
const MAX_REFUSALS = 3;

/**
 * Typed client for the daemon WebSocket. Same code on desktop and phone (D8).
 * Reconnects with backoff, re-subscribes topics, and rejects in-flight calls on disconnect.
 * A phone's socket can die without a close event (app suspended, network switched), so it has a
 * handshake timeout, a heartbeat, and `wake()` for the return to the foreground. While its app is not on screen
 * it has no connection at all (`pause()`).
 */
export class ApiClient {
  state: ConnState = 'connecting';
  role: ClientRole | null = null;
  app: AppInfo | null = null;
  requestParts = false;

  #ws: WebSocket | null = null;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #listeners = new Map<EventTopic, Set<Listener>>();
  #stateListeners = new Set<() => void>();
  #retry = 0;
  #token: string | null;
  #closed = false;
  #pairing = false;
  #refusals = 0;
  #startedAt = 0;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #handshake: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #probeTimer: ReturnType<typeof setTimeout> | undefined;
  #paused = false;
  #pausedAt = 0;
  #pauseTimer: ReturnType<typeof setTimeout> | undefined;
  /** Connecting again after a pause: calls wait for the connection instead of failing. */
  #resuming = false;
  /** Readers per session whose transcript is on screen. */
  #followed = new Map<string, number>();
  /** The subscription may have changed; sent once at the end of the tick, before the calls made in it. */
  #resubscribe = false;
  /** The subscription this socket has, as JSON. */
  #subscribed = '';
  /** Requests that wait for the subscription or the connection. */
  #outbox: string[] = [];
  /** Close code + reason of the last disconnect (4401 unauthorized, 4410 revoked, 4429 rate limited). */
  lastClose: { code: number; reason: string } | null = null;
  /** Last time a welcome arrived (ph-offline "Last seen"). */
  lastOpenAt: number | null = null;

  constructor(token: string | null) {
    this.#token = token;
  }

  get hasToken(): boolean {
    return !!this.#token;
  }

  /** The app is not on screen: this is true from `pause()` to `wake()`, also while the socket is still closing. */
  get paused(): boolean {
    return this.#paused;
  }

  connect(): void {
    this.#closed = false;
    if (this.#pairing || (this.#ws && this.#ws.readyState <= WebSocket.OPEN)) return;
    const ws = this.#open();
    ws.onopen = () =>
      ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: this.#token ?? undefined }));
    this.#adopt(ws);
    this.#handshake = setTimeout(() => this.#abandon(true), HANDSHAKE_TIMEOUT_MS);
  }

  /** "Try again": replace whatever socket there is, however alive it looks, without waiting for backoff. */
  retry(): void {
    this.#refusals = 0;
    this.#restart();
  }

  /** The app is back in the foreground or the network returned: reconnect now, or prove the socket works. */
  wake(): void {
    if (this.#closed || this.#pairing || this.state === 'unauthorized') return;
    if (this.#paused) this.#resume();
    else if (this.state === 'open') this.#probe(WAKE_PING_TIMEOUT_MS);
    // An attempt that just started may still succeed; an older one was likely frozen with the app.
    else if (this.state === 'offline' || Date.now() - this.#startedAt > 3000) this.#restart();
  }

  /**
   * The app left the screen. A phone closes its socket: at once, since the system may freeze the page right after
   * this, or when the calls in flight are answered. Nothing happens on the desktop, while pairing (the user looks up
   * the code elsewhere) or without a pairing.
   */
  pause(): void {
    if (this.#paused || this.#closed || this.#pairing || this.state === 'unauthorized') return;
    if (!this.#hasDeviceToken()) return;
    this.#paused = true;
    this.#pausedAt = Date.now();
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#probeTimer);
    clearInterval(this.#heartbeat);
    if (this.#pending.size) this.#pauseTimer = setTimeout(() => this.#suspend(), PAUSE_GRACE_MS);
    else this.#suspend();
  }

  #suspend(): void {
    clearTimeout(this.#pauseTimer);
    if (this.#ws) this.#abandon(false);
    else if (this.state !== 'paused') this.#setState('paused');
  }

  #resume(): void {
    // Timers stand still in a frozen page: the socket may be long dead although the grace never ran out here.
    const usable = this.#ws && Date.now() - this.#pausedAt < PAUSE_GRACE_MS;
    if (!usable) this.#suspend();
    clearTimeout(this.#pauseTimer);
    this.#paused = false;
    if (usable) {
      this.#startHeartbeat();
      this.#probe(WAKE_PING_TIMEOUT_MS);
    } else {
      this.#resuming = true;
      this.#restart();
    }
  }

  close(): void {
    this.#closed = true;
    this.#paused = false;
    clearTimeout(this.#pauseTimer);
    clearTimeout(this.#retryTimer);
    // A pairing socket keeps its handlers, so that `pair()` still settles.
    if (this.#pairing) this.#ws?.close();
    else this.#abandon(false);
  }

  /**
   * Pair this device (ph-pair → ph-confirm): hello with the one-time code, wait while the computer
   * compares words, then keep the device token in this app's own storage and stay connected.
   * Rejects with the close reason on a wrong code, a "they don't match", or a timeout.
   */
  pair(code: string, deviceName: string, progress: PairingProgress): Promise<void> {
    clearTimeout(this.#retryTimer);
    this.#abandon(false);
    this.#closed = false;
    this.#pairing = true;
    const ws = this.#open();
    const standalone =
      matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    return new Promise((resolve, reject) => {
      let welcomed = false;
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: 'hello',
            protocol: PROTOCOL_VERSION,
            pairing: { code, deviceName, kind: standalone ? 'installed-app' : 'browser' },
          }),
        );
      ws.onmessage = (ev) => {
        const f = JSON.parse(String(ev.data)) as ServerFrame;
        if (f.type === 'pairing') progress.onWords(f.words, f.expiresAt, f.hostname);
        else if (f.type === 'welcome') {
          if (f.deviceToken) {
            localStorage.setItem(DEVICE_TOKEN_KEY, f.deviceToken);
            this.#token = f.deviceToken;
          }
          welcomed = true;
          this.#pairing = false;
          this.#adopt(ws);
          this.#onFrame(f);
          resolve();
          // Left for the code on the computer and not back yet: nobody calls pause() for that any more.
          if (globalThis.document?.visibilityState === 'hidden') this.pause();
        }
      };
      ws.onclose = (ev) => {
        if (welcomed) return;
        this.#pairing = false;
        if (this.#ws === ws) this.#ws = null;
        this.lastClose = { code: ev.code, reason: ev.reason };
        this.#setState('unauthorized');
        reject(new Error(ev.reason || 'pairing failed'));
      };
    });
  }

  /** Forget this device's pairing locally (after unpair). */
  forgetDevice(): void {
    localStorage.removeItem(DEVICE_TOKEN_KEY);
    if (typeof navigator !== 'undefined') {
      const manager =
        typeof window !== 'undefined'
          ? (window as Window & { pushManager?: PushManager }).pushManager
          : undefined;
      void Promise.resolve()
        .then(() => navigator.serviceWorker?.getRegistration('/'))
        .catch(() => undefined)
        .then(async (reg) => {
          if (localStorage.getItem(DEVICE_TOKEN_KEY)) return;
          const [notes, sub] = await Promise.all([
            reg?.getNotifications?.().catch(() => []),
            (manager ?? reg?.pushManager)?.getSubscription().catch(() => null),
          ]);
          if (localStorage.getItem(DEVICE_TOKEN_KEY)) return;
          for (const note of notes ?? []) note.close();
          await sub?.unsubscribe();
        })
        .catch(() => {});
    }
    this.#token = null;
  }

  #hasDeviceToken(): boolean {
    return !!this.#token && this.#token === localStorage.getItem(DEVICE_TOKEN_KEY);
  }

  #open(): WebSocket {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${WS_PATH}`);
    this.#ws = ws;
    this.#startedAt = Date.now();
    this.#setState('connecting');
    return ws;
  }

  /** Install the normal handlers on a new socket, or on one that finished pairing. */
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
    if (this.#pairing) return;
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#pauseTimer);
    this.#paused = false;
    this.#retry = 0;
    this.#abandon(false);
    this.connect();
  }

  #drop(ws: WebSocket, code: number, reason: string, reconnect: boolean): void {
    if (this.#ws !== ws) return;
    this.#ws = null;
    this.#stopTimers();
    clearTimeout(this.#pauseTimer);
    this.lastClose = { code, reason };
    this.#resuming = false;
    this.#outbox = [];
    for (const p of this.#pending.values())
      p.reject(this.#paused ? new PausedError() : new Error('disconnected'));
    this.#pending.clear();

    // "hello timeout" shares 4401 with a refused token, but only says our hello was late.
    const refused = (code === 4401 && reason !== 'hello timeout') || code === 4429;
    const device = this.#hasDeviceToken();
    if (code === 4410) {
      // Revoked on the computer: the token is useless, forget it.
      if (device) this.forgetDevice();
      this.#paused = false;
      this.#setState('unauthorized');
      return;
    }
    // A refused device token is asked again (a daemon still starting up can refuse a good one) and is
    // never deleted here: only a revoke, unpairing or pairing again replaces it.
    if (refused && (!device || ++this.#refusals >= MAX_REFUSALS)) {
      this.#paused = false;
      this.#setState('unauthorized');
      return;
    }
    if (this.#paused) {
      this.#setState('paused');
      return;
    }
    this.#setState('offline');
    if (!reconnect || this.#closed) return;
    const wait = code === 4429 ? Number(/(\d+)s/.exec(reason)?.[1] ?? 30) * 1000 : 0;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(
      () => this.connect(),
      Math.max(wait, Math.min(10_000, 400 * 2 ** this.#retry++)),
    );
  }

  /** Ask for any answer; silence means the socket is dead. */
  #probe(timeoutMs: number): void {
    if (this.state !== 'open' || !this.#ws) return;
    clearTimeout(this.#probeTimer);
    this.#probeTimer = setTimeout(() => this.#abandon(true), timeoutMs);
    this.#ws.send(JSON.stringify({ type: 'req', id: this.#nextId++, method: 'app.info', params: {} }));
  }

  /** The desktop talks over loopback, which does not drop silently: no heartbeat there. */
  #startHeartbeat(): void {
    clearInterval(this.#heartbeat);
    if (this.role !== 'device' || this.#paused) return;
    this.#heartbeat = setInterval(() => {
      if (globalThis.document?.visibilityState !== 'hidden') this.#probe(PING_TIMEOUT_MS);
    }, PING_EVERY_MS);
  }

  #stopTimers(): void {
    clearTimeout(this.#handshake);
    clearTimeout(this.#probeTimer);
    clearInterval(this.#heartbeat);
  }

  call<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    if (this.state !== 'open' && !this.#resuming)
      return Promise.reject(this.#paused ? new PausedError() : new Error('not connected'));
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

  /** A reader shows this session's transcript: a phone gets `session.item` of the followed sessions only. */
  follow(sessionId: string): () => void {
    const change = (by: number) => {
      const readers = (this.#followed.get(sessionId) ?? 0) + by;
      if (readers) this.#followed.set(sessionId, readers);
      else this.#followed.delete(sessionId);
      this.#subscriptionChanged();
    };
    change(1);
    return () => change(-1);
  }

  onState(cb: () => void): () => void {
    this.#stateListeners.add(cb);
    return () => this.#stateListeners.delete(cb);
  }

  #onFrame(f: ServerFrame): void {
    clearTimeout(this.#probeTimer);
    if (f.type === 'welcome') {
      this.#stopTimers();
      this.#refusals = 0;
      this.role = f.role;
      this.requestParts = f.role === 'device' && f.requestParts === true;
      this.#startHeartbeat();
      this.app = f.app;
      this.#retry = 0;
      this.lastOpenAt = Date.now();
      this.#resuming = false;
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
      // Not at once: an answer can lead to the next call (start a session, then send its message).
      if (this.#paused) setTimeout(() => this.#paused && !this.#pending.size && this.#suspend(), 0);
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
    const followed = [...this.#followed.keys()];
    const params: MethodParams<'events.subscribe'> = {
      topics: [...this.#listeners.keys()],
      // More than the daemon takes: every session's items rather than silently missing some.
      ...(this.role === 'device' && followed.length <= MAX_FOLLOWED ? { sessions: followed } : {}),
    };
    const subscription = JSON.stringify(params);
    if (subscription !== this.#subscribed) {
      this.#subscribed = subscription;
      ws.send(JSON.stringify({ type: 'req', id: this.#nextId++, method: 'events.subscribe', params }));
    }
    for (const frame of this.#outbox.splice(0)) {
      if (!this.requestParts || frame.length <= REQUEST_PART_CHARS) {
        ws.send(frame);
        continue;
      }
      // Mobile relays can impose a smaller per-message limit than the daemon.
      for (let i = 0; i < frame.length; ) {
        let end = Math.min(frame.length, i + REQUEST_PART_CHARS);
        // Keep surrogate pairs together so each part's UTF-8 byte count adds up to the request size.
        const last = frame.charCodeAt(end - 1);
        if (end < frame.length && last >= 0xd800 && last <= 0xdbff) end--;
        ws.send(JSON.stringify({ type: 'part', data: frame.slice(i, end), more: end < frame.length }));
        i = end;
      }
    }
  }

  #setState(s: ConnState): void {
    this.state = s;
    for (const cb of this.#stateListeners) cb();
  }
}

/**
 * Where the token comes from, in order:
 * 1. `#token=…` in the URL (Electron desktop launch). Moved to sessionStorage and stripped from the URL.
 * 2. sessionStorage (reload of the same desktop window).
 * 3. `<meta name="dev-token">` (npm run dev only).
 * 4. localStorage device token (paired phone, written by the pairing flow, W5).
 */
/** True when this window holds a desktop token (Electron launch or `npm run dev`): the desktop UI. */
export function hasDesktopToken(): boolean {
  readToken();
  return !!(
    sessionStorage.getItem('desktopToken') ??
    document.querySelector<HTMLMetaElement>('meta[name="dev-token"]')?.content
  );
}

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
    localStorage.getItem(DEVICE_TOKEN_KEY)
  );
}
