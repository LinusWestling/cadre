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
import { Gather, type GatherTiming } from './gather.ts';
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

/** More lines than this do not fit a Lock Screen alert. */
const MAX_LINES = 3;

/** One alert for everything that came together: what needs an answer first, then what finished. */
export function combinedNote(
  notes: [PushNote, ...PushNote[]],
): Omit<PushNote, 'sessionId'> & { sessionId?: string } {
  const [first] = notes;
  if (notes.length === 1) return first;
  const sorted = [...notes].sort((a, b) => Number(a.kind === 'finished') - Number(b.kind === 'finished'));
  const lead = sorted[0] ?? first;
  const lines = [...new Set(sorted.map((n) => (n.title === lead.title ? n.body : `${n.title}: ${n.body}`)))];
  const more = lines.length - MAX_LINES;
  const { approval: _, sessionId, path, ...rest } = lead;
  const oneChat = notes.every((n) => n.sessionId === sessionId);
  return {
    ...rest,
    body: [...lines.slice(0, MAX_LINES), ...(more > 0 ? [`+${more} more`] : [])].join('\n'),
    ttl: Math.max(...notes.map((n) => n.ttl)),
    path: oneChat ? path : '/',
    ...(oneChat ? { sessionId } : {}),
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

interface Item {
  note: PushNote;
  question: OpenQuestion | undefined;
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
  gather?: GatherTiming;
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
 * finished, with everything it started. A turn that ends while something still goes on is neither. What comes close
 * together is one alert, and what is answered before it goes out is none (D123).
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
  /** Alerts waiting for others to go with, by topic, and the phones that were off when each came. */
  readonly #queued = new Map<string, { note: PushNote; to: Set<string> }>();
  readonly #gather: Gather;
  #off: () => void;

  constructor(deps: NotifierDeps) {
    this.#d = deps;
    this.#timing = deps.timing ?? DEFAULT_TIMING;
    this.#gather = new Gather(() => this.#flush(), deps.gather);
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
    this.#gather.cancel();
    this.#queued.clear();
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
    this.#queued.delete(`done${id}`);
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
    this.#questions.set(note.topic, { note, event, waiting: new Set(this.#targets().keys()) });
    this.#send(note);
  }

  #clearQuestions(sessionId: string): void {
    for (const [key, { note }] of this.#queued)
      if (note.sessionId === sessionId && note.kind === 'approval') this.#queued.delete(key);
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
        if (before && turnFinished(before, s)) {
          // Every run of a repeating schedule ends: only the turn that set it up was news.
          if (!s.scheduled) this.#owed.add(s.id);
        }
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
          this.#queued.delete(key);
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
        this.#queued.delete(requestId);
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
        this.#queued.delete((data as SpawnResolution).requestId);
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

  /** Goes out with whatever else comes in the next seconds, unless it is dealt with first. */
  #send(note: PushNote): void {
    const d = this.#d;
    const known = this.#queued.get(note.topic);
    if (known) {
      known.note = note;
      return;
    }
    const question = this.#questions.get(note.topic);
    const targets = this.#targets();
    const webLive = d.connectedDeviceIds(question?.event);
    const nativeLive = question ? webLive : d.connectedDeviceIds('session.updated');
    // A phone that is on right now shows it in the app.
    const to = [...(question?.waiting ?? targets.keys())].filter((id) => {
      const target = targets.get(id);
      return !target || !('registration' in target ? nativeLive : webLive).has(id);
    });
    if (!to.length) return;
    this.#queued.set(note.topic, { note, to: new Set(to) });
    this.#gather.add();
  }

  /** One push per phone. Dispatch independently so an unavailable web endpoint cannot hold up an iPhone alert. */
  #flush(): void {
    const d = this.#d;
    const queued = [...this.#queued.values()];
    this.#queued.clear();
    const targets = this.#targets();
    const byDevice = new Map<string, Item[]>();
    for (const { note, to } of queued) {
      // It went on working while the alert waited: that was not the end.
      if (note.kind === 'finished' && !this.#quiet(note.sessionId, d.sessions())) {
        this.#owed.add(note.sessionId);
        continue;
      }
      const question = this.#questions.get(note.topic);
      const webLive = d.connectedDeviceIds(question?.event);
      const nativeLive = question ? webLive : d.connectedDeviceIds('session.updated');
      for (const id of question?.waiting ?? to) {
        const target = targets.get(id);
        if (!target || (question && !d.devices.notificationPreferences(id).standard.approval)) {
          question?.waiting.delete(id);
          continue;
        }
        if (('registration' in target ? nativeLive : webLive).has(id)) continue;
        question?.waiting.delete(id);
        byDevice.set(id, [...(byDevice.get(id) ?? []), { note, question }]);
      }
    }
    for (const [id, items] of byDevice) {
      const target = targets.get(id);
      if (!target) continue;
      if ('registration' in target) void this.#native(items, id, target.registration);
      else void this.#web(items, id, target.sub.endpoint);
    }
  }

  /** A failed question is sent again when the phone's state changes. */
  #again(items: Item[], id: string): void {
    for (const { note, question } of items)
      if (question && this.#questions.get(note.topic) === question) question.waiting.add(id);
  }

  /** What of it still holds once the keys are loaded, as one alert. */
  #still(items: Item[], id: string) {
    const [first, ...rest] = items
      .filter(({ note, question }) => this.#preferences(note, id, question))
      .map(({ note }) => note);
    return first && combinedNote([first, ...rest]);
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

  async #web(items: Item[], id: string, endpoint: string): Promise<void> {
    const d = this.#d;
    try {
      const sender = await d.sender();
      const sub = d.devices.pushTargets().find((t) => t.deviceId === id)?.sub;
      if (!sub || sub.endpoint !== endpoint) return;
      const note = this.#still(items, id);
      if (!note) return;
      const msg: DeclarativePush = {
        web_push: 8030,
        notification: {
          title: note.title,
          body: note.body,
          navigate: new URL(note.path, d.appOrigin()).href,
          tag: note.topic,
        },
      };
      const r = await sender.send(sub, msg, { ttl: note.ttl, topic: note.topic });
      if (r.gone) await d.devices.dropPushEndpoint(sub.endpoint);
      if (!r.ok) d.log.warn('push refused', { status: r.status, device: id });
    } catch (e) {
      this.#again(items, id);
      d.log.warn('push not sent', { device: id, error: String(e) });
    }
  }

  async #native(all: Item[], id: string, original: NativePushRegistration): Promise<void> {
    const d = this.#d;
    let items = all;
    try {
      const sender = await d.nativeSender?.();
      if (d.connectedDeviceIds('session.updated').has(id)) items = items.filter((i) => i.question);
      if (!sender || !items.length) return;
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
      const note = this.#still(items, id);
      if (!note) return;
      const preferences = d.devices.notificationPreferences(id);
      const alert: NativeAlert = {
        version: 1,
        kind: note.kind,
        title: note.title,
        body: note.body,
        path: note.path,
        ...(note.sessionId ? { sessionId: note.sessionId } : {}),
        ...(note.approval && !target?.connect ? { approval: { ...note.approval, authenticate: false } } : {}),
      };
      const r = await sender.sendAlert(registration, alert, preferences, {
        ttl: note.ttl,
        topic: note.topic,
      });
      if (r.gone || r.revoked) await d.devices.dropNativePush(id, registration);
      if (!r.ok) d.log.warn('native push refused', { status: r.status, device: id });
    } catch (e) {
      this.#again(items, id);
      d.log.warn('native push not sent', { device: id, error: String(e) });
    }
  }
}
