import type { NotificationPreferences } from '@aieditor/shared';
import {
  APP_NAME,
  type NativeAttention,
  notificationContext,
  type PermissionRequest,
  type PermissionResolution,
  PHONE_STATUS,
  requestStatus,
  type SessionSummary,
  type SpawnRequest,
  type SpawnResolution,
} from '@aieditor/shared';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import type { NativeAlert, NativePushSender } from './apns.ts';
import type { Devices } from './devices.ts';
import type { DeclarativePush, WebPushSender } from './webpush.ts';

/** What the lock screen may show (§4.7, NOTES q18): repo and session names only. Never commands or code. */
export interface PushNote {
  kind: 'approval' | 'finished';
  title: (typeof PHONE_STATUS)[keyof typeof PHONE_STATUS];
  body: string;
  sessionId: string;
  approval?: Omit<NonNullable<NativeAlert['approval']>, 'authenticate'>;
  /** Path + query inside the app, e.g. `/?session=abc`. */
  path: string;
  /** Replaces an undelivered push with the same topic. */
  topic: string;
  ttl: number;
}

export function approvalActions(req: PermissionRequest): PushNote['approval'] | undefined {
  if (
    requestStatus(req) === PHONE_STATUS.questions ||
    req.detail?.tool === 'switch_mode' ||
    req.detail?.tool === 'ExitPlanMode'
  )
    return undefined;
  const allow = req.options.find((o) => o.kind === 'allow_once');
  const deny = req.options.find((o) => o.kind === 'reject_once');
  return allow && deny ? { requestId: req.id, allowOptionId: allow.id, denyOptionId: deny.id } : undefined;
}

export function approvalNote(req: PermissionRequest, s: SessionSummary | undefined, repo: string): PushNote {
  const approval = approvalActions(req);
  return {
    kind: 'approval',
    sessionId: req.sessionId,
    ...(approval ? { approval } : {}),
    title: requestStatus(req),
    body: notificationContext(repo, s?.title),
    // `req` lets the phone say "already handled" when it was answered elsewhere (ph-stale).
    path: `/?session=${encodeURIComponent(req.sessionId)}&req=${encodeURIComponent(req.id)}`,
    topic: req.id,
    ttl: 600, // an old approval push is stale anyway (ph-stale)
  };
}

function spawnNote(req: SpawnRequest, parent: SessionSummary | undefined, repo: string): PushNote {
  return {
    kind: 'approval',
    sessionId: req.parentSessionId,
    title: PHONE_STATUS.permission,
    body: notificationContext(repo, parent?.title ?? req.parentTitle),
    path: `/?session=${encodeURIComponent(req.parentSessionId)}`,
    topic: req.id,
    ttl: 600,
  };
}

function finishedNote(s: SessionSummary, repo: string): PushNote {
  return {
    kind: 'finished',
    sessionId: s.id,
    title: PHONE_STATUS.completed,
    body: notificationContext(repo, s.title),
    path: `/?session=${encodeURIComponent(s.id)}`,
    topic: `done${s.id}`,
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
  nativeSender?: () => Promise<NativePushSender>;
  repoName: (repoId: string) => string;
  /** Remote app origin (navigate URLs must be absolute and on the PWA's origin). */
  appOrigin: () => string;
  /** Devices with a live socket see it in the app; no push to them. */
  connectedDeviceIds: (topic?: 'session.updated') => Set<string>;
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
  /** A cursor move or a new dialog page updates the same question. */
  readonly #dialogs = new Set<string>();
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
    if ([...this.#dialogs].some((id) => tree.has(id))) return false;
    if ([...this.#spawns.values()].some((parent) => tree.has(parent))) return false;
    return !all.some((s) => tree.has(s.id) && !s.archived && (BUSY.has(s.state) || !!s.background));
  }

  #forget(id: string): void {
    this.#owed.delete(id);
    clearTimeout(this.#settling.get(id));
    this.#settling.delete(id);
  }

  #session(id: string): SessionSummary | undefined {
    return this.#sessions.get(id) ?? this.#d.sessions().find((s) => s.id === id);
  }

  #ask(r: PermissionRequest): void {
    const s = this.#session(r.sessionId);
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
        if (s.archived || s.state === 'stopped' || s.state === 'error') this.#dialogs.delete(s.id);
        if (before && turnFinished(before, s)) this.#owed.add(s.id);
        // Stopped, failed or put away: the user did that, or sees it in the app.
        else if (s.archived || wasStopped(s) || (before && isWorking(before) && !isWorking(s)))
          this.#forget(s.id);
        this.#settle();
        break;
      }
      case 'native.attention': {
        const { sessionId, dialog } = data as NativeAttention;
        if (!dialog) {
          if (this.#dialogs.delete(sessionId)) this.#settle();
          break;
        }
        const s = this.#session(sessionId);
        if (!s || s.archived || this.#dialogs.has(sessionId)) break;
        this.#dialogs.add(sessionId);
        this.#settle();
        void this.#send({
          kind: 'approval',
          title: PHONE_STATUS.questions,
          body: notificationContext(d.repoName(s.repoId), s.title),
          sessionId,
          path: `/?session=${encodeURIComponent(sessionId)}`,
          topic: `dialog-${sessionId}`,
          ttl: 600,
        });
        break;
      }
      case 'session.removed': {
        const { sessionId } = data as { sessionId: string };
        this.#sessions.delete(sessionId);
        this.#dialogs.delete(sessionId);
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
        const parent = this.#session(r.parentSessionId);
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

  /** Encrypt and send to every eligible device that isn't looking at the app right now. */
  async #send(note: PushNote): Promise<void> {
    const d = this.#d;
    const live = d.connectedDeviceIds();
    const web = d.devices.pushTargets().filter((t) => !live.has(t.deviceId));
    const watching = d.connectedDeviceIds('session.updated');
    const native = d.devices.nativePushTargets().filter((t) => !watching.has(t.deviceId));
    const enabled = (p: NotificationPreferences): boolean =>
      note.kind === 'finished' ? p.standard.finished : p.standard.approval;

    if (web.length) {
      try {
        const sender = await d.sender();
        const msg: DeclarativePush = {
          web_push: 8030,
          notification: {
            title: note.title,
            body: note.body,
            navigate: new URL(note.path, d.appOrigin()).href,
            tag: note.topic,
          },
        };
        await Promise.all(
          web.map(async (t) => {
            try {
              if (!enabled(d.devices.notificationPreferences(t.deviceId))) return;
              const r = await sender.send(t.sub, msg, { ttl: note.ttl, topic: note.topic });
              if (r.gone) await d.devices.dropPushEndpoint(t.sub.endpoint);
              if (!r.ok) d.log.warn('push refused', { status: r.status, device: t.deviceId });
            } catch (e) {
              d.log.warn('push failed', { device: t.deviceId, error: String(e) });
            }
          }),
        );
      } catch (e) {
        // No keys or no address to link to: a notification that cannot be built is skipped, never thrown.
        d.log.warn('push not sent', { error: String(e) });
      }
    }

    if (native.length && d.nativeSender) {
      try {
        const sender = await d.nativeSender();
        const connected = d.connectedDeviceIds('session.updated');
        const current = new Map(d.devices.nativePushTargets().map((t) => [t.deviceId, t.registration]));
        await Promise.all(
          native.map(async (t) => {
            if (connected.has(t.deviceId) || current.get(t.deviceId) !== t.registration) return;
            const preferences = d.devices.notificationPreferences(t.deviceId);
            if (!enabled(preferences)) return;
            try {
              const alert: NativeAlert = {
                version: 1,
                kind: note.kind,
                title: note.title,
                body: note.body,
                path: note.path,
                sessionId: note.sessionId,
                ...(note.approval ? { approval: { ...note.approval, authenticate: false } } : {}),
              };
              const r = await sender.sendAlert(t.registration, alert, preferences, {
                ttl: note.ttl,
                topic: note.topic,
              });
              if (r.gone || r.revoked) await d.devices.dropNativePush(t.deviceId, t.registration);
              if (!r.ok) d.log.warn('native push refused', { status: r.status, device: t.deviceId });
            } catch (e) {
              d.log.warn('native push failed', { device: t.deviceId, error: String(e) });
            }
          }),
        );
      } catch (e) {
        d.log.warn('native push not sent', { error: String(e) });
      }
    }
  }
}
