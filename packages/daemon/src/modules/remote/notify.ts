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
  SUMMARY_KEY,
} from '@aieditor/shared';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import type { NativeAlert, NativePushSender } from './apns.ts';
import type { Devices, NativePushRegistration } from './devices.ts';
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

type QuestionEvent = 'permission.requested' | 'native.attention';

interface OpenQuestion {
  note: PushNote;
  event: QuestionEvent;
  /** Only phones subscribed to push when the question arrived. Remove each before sending. */
  waiting: Set<string>;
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
  /** Devices receiving the event in the app. A background socket may not subscribe to it. */
  connectedDeviceIds: (topic?: 'session.updated' | QuestionEvent) => Set<string>;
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
  readonly #questions = new Map<string, OpenQuestion>();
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
    this.#questions.clear();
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
    this.#send(finishedNote(s, this.#d.repoName(s.repoId)));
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
    for (const { event, note } of this.#questions.values())
      if (event === 'native.attention' && tree.has(note.sessionId)) return false;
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
    const note = approvalNote(r, s, s ? this.#d.repoName(s.repoId) : APP_NAME);
    if (note.title === PHONE_STATUS.questions) this.#question(note, 'permission.requested');
    else this.#send(note);
  }

  #question(note: PushNote, event: QuestionEvent): void {
    if (this.#questions.has(note.topic)) return;
    const targets = this.#targets();
    this.#questions.set(note.topic, { note, event, waiting: new Set(targets.keys()) });
    this.#send(note, targets);
  }

  #clearQuestions(sessionId: string): void {
    for (const [key, { note }] of this.#questions)
      if (note.sessionId === sessionId) this.#questions.delete(key);
  }

  #on(topic: string, data: unknown): void {
    const d = this.#d;
    switch (topic) {
      case 'devices.changed':
        // A phone can lock as the question arrives. Its socket may linger until the next heartbeat.
        for (const q of this.#questions.values()) if (q.waiting.size) this.#send(q.note);
        break;
      case 'session.created':
      case 'session.updated': {
        const s = data as SessionSummary;
        const before = this.#sessions.get(s.id);
        this.#sessions.set(s.id, s);
        if (s.archived || s.state === 'stopped' || s.state === 'error') this.#clearQuestions(s.id);
        if (before && turnFinished(before, s)) this.#owed.add(s.id);
        // Stopped, failed or put away: the user did that, or sees it in the app.
        else if (s.archived || wasStopped(s) || (before && isWorking(before) && !isWorking(s)))
          this.#forget(s.id);
        this.#settle();
        break;
      }
      case 'native.attention': {
        const { sessionId, dialog } = data as NativeAttention;
        const key = `dialog-${sessionId}`;
        if (!dialog) {
          if (this.#questions.delete(key)) this.#settle();
          break;
        }
        const s = this.#session(sessionId);
        if (!s || s.archived || this.#questions.has(key)) break;
        this.#question(
          {
            kind: 'approval',
            title: PHONE_STATUS.questions,
            body: notificationContext(d.repoName(s.repoId), s.title),
            sessionId,
            path: `/?session=${encodeURIComponent(sessionId)}`,
            topic: key,
            ttl: 600,
          },
          'native.attention',
        );
        this.#settle();
        break;
      }
      case 'session.removed': {
        const { sessionId } = data as { sessionId: string };
        this.#sessions.delete(sessionId);
        this.#clearQuestions(sessionId);
        this.#forget(sessionId);
        this.#settle();
        break;
      }
      case 'permission.requested': {
        const r = data as PermissionRequest;
        if (requestStatus(r) === PHONE_STATUS.questions || !d.agentMayAnswer?.(r)) {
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
        this.#questions.delete(requestId);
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
        this.#send(spawnNote(r, parent, parent ? d.repoName(parent.repoId) : APP_NAME));
        break;
      }
      case 'hub.spawnResolved':
        this.#spawnsSent.delete((data as SpawnResolution).requestId);
        this.#spawns.delete((data as SpawnResolution).requestId);
        this.#settle();
        break;
    }
  }

  /** Prefer native push when a paired phone also has a web subscription. */
  #targets() {
    const d = this.#d;
    const native = d.nativeSender ? d.devices.nativePushTargets() : [];
    return new Map([...d.devices.pushTargets(), ...native].map((target) => [target.deviceId, target]));
  }

  /** Dispatch independently so an unavailable web endpoint cannot hold up an iPhone alert. */
  #send(note: PushNote, targets = this.#targets()): void {
    const d = this.#d;
    const question = this.#questions.get(note.topic);
    const webLive = d.connectedDeviceIds(question?.event);
    const nativeLive = question ? webLive : d.connectedDeviceIds('session.updated');
    for (const id of question?.waiting ?? targets.keys()) {
      const target = targets.get(id);
      if (!target || (question && !d.devices.notificationPreferences(id).standard.approval)) {
        question?.waiting.delete(id);
        continue;
      }
      const native = 'registration' in target;
      if ((native ? nativeLive : webLive).has(id)) continue;
      question?.waiting.delete(id);
      if (native) void this.#native(note, id, target.registration, question);
      else void this.#web(note, id, target.sub.endpoint, question);
    }
  }

  /** Recheck after loading keys. An answer, reconnect or opt-out may have won the race. */
  #preferences(note: PushNote, id: string, question?: OpenQuestion) {
    const d = this.#d;
    if (question && this.#questions.get(note.topic) !== question) return;
    const preferences = d.devices.notificationPreferences(id);
    if (note.kind === 'finished' ? !preferences.standard.finished : !preferences.standard.approval) return;
    if (question && d.connectedDeviceIds(question.event).has(id)) {
      question.waiting.add(id);
      return;
    }
    return preferences;
  }

  async #web(note: PushNote, id: string, endpoint: string, question?: OpenQuestion): Promise<void> {
    const d = this.#d;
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
      const sub = d.devices.pushTargets().find((t) => t.deviceId === id)?.sub;
      if (!sub || sub.endpoint !== endpoint || !this.#preferences(note, id, question)) return;
      const r = await sender.send(sub, msg, { ttl: note.ttl, topic: note.topic });
      if (r.gone) await d.devices.dropPushEndpoint(sub.endpoint);
      if (!r.ok) d.log.warn('push refused', { status: r.status, device: id });
    } catch (e) {
      if (question && this.#questions.get(note.topic) === question) question.waiting.add(id);
      d.log.warn('push not sent', { device: id, error: String(e) });
    }
  }

  async #native(
    note: PushNote,
    id: string,
    original: NativePushRegistration,
    question?: OpenQuestion,
  ): Promise<void> {
    const d = this.#d;
    try {
      const sender = await d.nativeSender?.();
      if (!sender || (!question && d.connectedDeviceIds('session.updated').has(id))) return;
      // ActivityKit token updates replace the registration object, but the phone is still paired.
      const target = d.devices.nativePushTargets().find((t) => t.deviceId === id);
      const registration = target?.registration;
      if (
        !registration ||
        registration.deviceToken !== original.deviceToken ||
        registration.capability !== original.capability ||
        registration.encryptionKey !== original.encryptionKey
      )
        return;
      // The summary carries the first attention alert. Never also send a per-chat banner.
      if (registration.summary && (registration.pushToStartToken || registration.activities[SUMMARY_KEY]))
        return;
      const preferences = this.#preferences(note, id, question);
      if (!preferences) return;
      const alert: NativeAlert = {
        version: 1,
        kind: note.kind,
        title: note.title,
        body: note.body,
        path: note.path,
        sessionId: note.sessionId,
        ...(note.approval && !target?.connect ? { approval: { ...note.approval, authenticate: false } } : {}),
      };
      const r = await sender.sendAlert(registration, alert, preferences, {
        ttl: note.ttl,
        topic: note.topic,
      });
      if (r.gone || r.revoked) await d.devices.dropNativePush(id, registration);
      if (!r.ok) d.log.warn('native push refused', { status: r.status, device: id });
    } catch (e) {
      if (question && this.#questions.get(note.topic) === question) question.waiting.add(id);
      d.log.warn('native push not sent', { device: id, error: String(e) });
    }
  }
}
