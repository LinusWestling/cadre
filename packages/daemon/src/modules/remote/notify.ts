import {
  APP_NAME,
  type PermissionRequest,
  type PermissionResolution,
  PROVIDERS,
  type SessionSummary,
  type SpawnRequest,
  type SpawnResolution,
} from '@aieditor/shared';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import type { Devices } from './devices.ts';
import type { DeclarativePush, WebPushSender } from './webpush.ts';

/** What the lock screen may show (§4.7, NOTES q18): repo and session names only. Never commands or code. */
interface PushNote {
  title: string;
  body: string;
  /** Path + query inside the app, e.g. `/?session=abc`. */
  path: string;
  /** Replaces an undelivered push with the same topic. */
  topic: string;
  ttl: number;
}

const WHAT: Record<PermissionRequest['kind'], string> = {
  shell: 'run a command',
  network: 'use the network',
  'outside-repo': 'work outside the repo',
  edit: 'edit files',
  mcp: 'use a tool',
  spawn: 'start a session',
  question: 'ask you something',
  other: 'do something that needs your OK',
};

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const label = (p: SessionSummary['provider'] | undefined) => (p ? PROVIDERS[p].label : 'An agent');

export function approvalNote(req: PermissionRequest, s: SessionSummary | undefined, repo: string): PushNote {
  const where = s ? ` in “${clip(s.title)}”` : '';
  return {
    title: req.questions || req.limitRaise ? `Question · ${repo}` : `Approval needed · ${repo}`,
    body:
      req.questions || req.limitRaise
        ? `${label(s?.provider)} asks${where}: ${clip(req.title, 100)}`
        : `${label(s?.provider)} wants to ${WHAT[req.kind] ?? WHAT.other}${where}.`,
    // `req` lets the phone say "already handled" when it was answered elsewhere (ph-stale).
    path: `/?session=${encodeURIComponent(req.sessionId)}&req=${encodeURIComponent(req.id)}`,
    topic: req.id,
    ttl: 600, // an old approval push is stale anyway (ph-stale)
  };
}

function spawnNote(req: SpawnRequest, parent: SessionSummary | undefined, repo: string): PushNote {
  return {
    title: `Spawn request · ${repo}`,
    body: `${label(parent?.provider)} wants to start a ${PROVIDERS[req.provider].label} session.`,
    path: `/?session=${encodeURIComponent(req.parentSessionId)}`,
    topic: req.id,
    ttl: 600,
  };
}

function finishedNote(s: SessionSummary, repo: string): PushNote {
  return {
    title: `Session finished · ${repo}`,
    body: `“${clip(s.title)}” is done.`,
    path: `/?session=${encodeURIComponent(s.id)}`,
    topic: `done${s.id}`,
    ttl: 86_400,
  };
}

function loginNote(s: SessionSummary): PushNote {
  return {
    title: `Login needed · ${PROVIDERS[s.provider].label}`,
    body: 'Log in on your computer. Your sessions are paused until then.',
    path: `/?session=${encodeURIComponent(s.id)}`,
    topic: `login-${s.provider}`,
    ttl: 86_400,
  };
}

/** The user stopped it. */
const wasStopped = (s: SessionSummary): boolean =>
  s.statusLine === 'stopped' || s.statusLine === 'interrupted';

const isWorking = (s: SessionSummary): boolean => s.state === 'running' || s.state === 'waiting';

/** A top-level session completed an active turn. Repeated idle updates leave the state unchanged. */
function turnFinished(before: SessionSummary, session: SessionSummary): boolean {
  return (
    isWorking(before) &&
    before.statusLine !== 'stopping' &&
    session.state === 'idle' &&
    !session.archived &&
    !session.parentId &&
    session.origin !== 'subagent' &&
    !wasStopped(session) &&
    session.statusLine !== 'error · your turn'
  );
}

export interface NotifierDeps {
  bus: EventBus;
  log: Logger;
  devices: Devices;
  sender: () => Promise<WebPushSender>;
  repoName: (repoId: string) => string;
  /** Remote app origin (navigate URLs must be absolute and on the PWA's origin). */
  appOrigin: () => string;
  /** Devices with a live socket see it in the app; no push to them. */
  connectedDeviceIds: () => Set<string>;
  sessions: () => SessionSummary[];
  /** Can the parent agent answer this request? */
  agentMayAnswer?: (request: PermissionRequest) => boolean;
  /** Tests shorten both. */
  timing?: NotifierTiming;
}

export interface NotifierTiming {
  /** How long everything must be quiet before work counts as finished: a report may still wake the parent. */
  settleMs: number;
  /** How long a parent agent has to answer its child's request before the user is called. */
  parentMs: number;
}

const DEFAULT_TIMING: NotifierTiming = { settleMs: 30_000, parentMs: 2 * 60_000 };

/** States in which a session works, or goes on when something outside it happens. */
const BUSY: ReadonlySet<SessionSummary['state']> = new Set([
  'starting',
  'running',
  'waiting',
  'paused',
  'login-needed',
]);

/**
 * Calls the user for two things only (D7, D104): somebody has to answer, or the work of a top-level session is
 * finished, with everything it started. A turn that ends while something still goes on is neither.
 */
export class PushNotifier {
  #d: NotifierDeps;
  readonly #timing: NotifierTiming;
  /** Top-level sessions whose last turn ended well and that the user has not heard about yet. */
  readonly #owed = new Set<string>();
  readonly #settling = new Map<string, NodeJS.Timeout>();
  /** Requests a parent agent may still answer. */
  readonly #withParent = new Map<string, NodeJS.Timeout>();
  /** Spawn requests without a decision: request id → parent session. */
  readonly #spawns = new Map<string, string>();
  #sessions = new Map<string, SessionSummary>();
  #spawnsSent = new Set<string>();
  #off: () => void;

  constructor(deps: NotifierDeps) {
    this.#d = deps;
    this.#timing = deps.timing ?? DEFAULT_TIMING;
    this.#off = deps.bus.onAny((topic, data) => {
      try {
        this.#on(topic, data);
      } catch (e) {
        deps.log.error('push trigger failed', { topic, error: String(e) });
      }
    });
  }

  dispose(): void {
    this.#off();
    for (const t of [...this.#settling.values(), ...this.#withParent.values()]) clearTimeout(t);
    this.#settling.clear();
    this.#withParent.clear();
  }

  /** Start, keep or call off the wait before "finished", for every session the user has not heard about. */
  #settle(): void {
    if (!this.#owed.size) return;
    const all = this.#d.sessions();
    for (const id of this.#owed) {
      if (!this.#quiet(id, all)) {
        clearTimeout(this.#settling.get(id));
        this.#settling.delete(id);
      } else if (!this.#settling.has(id)) {
        const timer = setTimeout(() => this.#finished(id), this.#timing.settleMs);
        timer.unref();
        this.#settling.set(id, timer);
      }
    }
  }

  #finished(id: string): void {
    this.#settling.delete(id);
    const all = this.#d.sessions();
    const s = all.find((x) => x.id === id);
    if (!s || !this.#quiet(id, all)) return;
    this.#owed.delete(id);
    void this.#send(finishedNote(s, this.#d.repoName(s.repoId)));
  }

  /** The session is idle, and nothing it or anything below it has going can start it again. */
  #quiet(id: string, all: SessionSummary[]): boolean {
    const root = all.find((s) => s.id === id);
    if (root?.state !== 'idle') return false;
    const tree = new Set([id]);
    // Until nothing is added: the list is in no particular order. Through archived sessions too: one below
    // them can be at work again.
    for (let size = 0; size !== tree.size; ) {
      size = tree.size;
      for (const s of all) if (s.parentId && tree.has(s.parentId)) tree.add(s.id);
    }
    if ([...this.#spawns.values()].some((parent) => tree.has(parent))) return false;
    return !all.some((s) => tree.has(s.id) && !s.archived && (BUSY.has(s.state) || !!s.background));
  }

  #forget(id: string): void {
    this.#owed.delete(id);
    clearTimeout(this.#settling.get(id));
    this.#settling.delete(id);
  }

  #ask(r: PermissionRequest): void {
    const s = this.#sessions.get(r.sessionId);
    void this.#send(approvalNote(r, s, s ? this.#d.repoName(s.repoId) : APP_NAME));
  }

  #on(topic: string, data: unknown): void {
    const d = this.#d;
    switch (topic) {
      case 'session.created':
      case 'session.updated': {
        const s = data as SessionSummary;
        const before = this.#sessions.get(s.id);
        this.#sessions.set(s.id, s);
        if (before && turnFinished(before, s)) this.#owed.add(s.id);
        // Stopped, failed or put away: the user did that, or sees it in the app.
        else if (s.archived || wasStopped(s) || (before && isWorking(before) && !isWorking(s)))
          this.#forget(s.id);
        this.#settle();
        if (
          before &&
          before.state !== 'login-needed' &&
          s.state === 'login-needed' &&
          !s.archived &&
          s.origin !== 'subagent' &&
          ![...this.#sessions.values()].some(
            (other) =>
              other.id !== s.id &&
              other.provider === s.provider &&
              other.state === 'login-needed' &&
              !other.archived &&
              other.origin !== 'subagent',
          )
        )
          void this.#send(loginNote(s));
        break;
      }
      case 'session.removed': {
        const { sessionId } = data as { sessionId: string };
        this.#sessions.delete(sessionId);
        this.#forget(sessionId);
        this.#settle();
        break;
      }
      case 'permission.requested': {
        const r = data as PermissionRequest;
        if (!d.agentMayAnswer?.(r)) {
          this.#ask(r);
          break;
        }
        const timer = setTimeout(() => {
          this.#withParent.delete(r.id);
          this.#ask(r);
        }, this.#timing.parentMs);
        timer.unref();
        clearTimeout(this.#withParent.get(r.id));
        this.#withParent.set(r.id, timer);
        break;
      }
      case 'permission.resolved': {
        const { requestId } = data as PermissionResolution;
        clearTimeout(this.#withParent.get(requestId));
        this.#withParent.delete(requestId);
        break;
      }
      case 'hub.spawnRequested': {
        const r = data as SpawnRequest;
        this.#spawns.set(r.id, r.parentSessionId);
        this.#settle();
        // Pending cards can be re-emitted as capacity changes. Queued spawns start automatically.
        if (r.state === 'queued' || this.#spawnsSent.has(r.id)) break;
        this.#spawnsSent.add(r.id);
        const parent = this.#sessions.get(r.parentSessionId);
        void this.#send(spawnNote(r, parent, parent ? d.repoName(parent.repoId) : APP_NAME));
        break;
      }
      case 'hub.spawnResolved':
        this.#spawnsSent.delete((data as SpawnResolution).requestId);
        this.#spawns.delete((data as SpawnResolution).requestId);
        this.#settle();
        break;
    }
  }

  /** Encrypt and send to every subscribed device that isn't looking at the app right now. */
  async #send(note: PushNote): Promise<void> {
    const d = this.#d;
    const live = d.connectedDeviceIds();
    const targets = d.devices.pushTargets().filter((t) => !live.has(t.deviceId));
    if (!targets.length) return;
    let sender: Awaited<ReturnType<typeof d.sender>>;
    let msg: DeclarativePush;
    try {
      sender = await d.sender();
      msg = {
        web_push: 8030,
        notification: {
          title: note.title,
          body: note.body,
          navigate: new URL(note.path, d.appOrigin()).href,
          tag: note.topic,
        },
      };
    } catch (e) {
      // No keys or no address to link to: a notification that cannot be built is skipped, never thrown.
      d.log.warn('push not sent', { error: String(e) });
      return;
    }
    await Promise.all(
      targets.map(async (t) => {
        try {
          const r = await sender.send(t.sub, msg, { ttl: note.ttl, topic: note.topic });
          if (r.gone) await d.devices.dropPushEndpoint(t.sub.endpoint);
          if (!r.ok) d.log.warn('push refused', { status: r.status, device: t.deviceId });
        } catch (e) {
          d.log.warn('push failed', { device: t.deviceId, error: String(e) });
        }
      }),
    );
  }
}
