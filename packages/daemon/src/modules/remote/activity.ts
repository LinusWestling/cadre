import {
  APP_NAME,
  INACTIVE_STATES,
  inactiveSince,
  liveSummary,
  type NativeAttention,
  type NotificationPreferences,
  type PermissionRequest,
  type PermissionResolution,
  PHONE_STATUS,
  requestStatus,
  type SessionSummary,
  type SpawnRequest,
  type SpawnResolution,
  SUMMARY_KEY,
  SUMMARY_LINGER_MS,
} from '@aieditor/shared';
import type { EventBus } from '../../core/events.ts';
import type { Logger } from '../../core/log.ts';
import {
  type NativeActivityPush,
  type NativeActivityState,
  type NativePushSender,
  PUSHED_STEP,
} from './apns.ts';
import type { Devices, NativePushRegistration } from './devices.ts';
import { Gather, type GatherTiming } from './gather.ts';
import { approvalActions } from './notify.ts';

const QUESTION_TOPICS = ['permission.requested', 'native.attention', 'hub.spawnRequested'] as const;

interface ActivityDeps {
  bus: EventBus;
  devices: Devices;
  sender: () => Promise<NativePushSender>;
  /** Without a topic: the phones that follow the sessions themselves. */
  connectedDeviceIds: (
    topic?: 'permission.requested' | 'native.attention' | 'hub.spawnRequested',
  ) => Set<string>;
  log: Logger;
  now?: () => number;
  gather?: GatherTiming;
}

/** What a push is worth sending for. Tool calls alone are not: the count goes along with the next one. */
const fingerprintOf = (token: string | undefined, state: NativeActivityState | null): string =>
  state ? JSON.stringify([token, { ...state, tools: undefined }]) : '';

const running = (s: SessionSummary): boolean => s.state === 'starting' || s.state === 'running';
const goesLive = (p: NotificationPreferences, id: string): boolean =>
  p.visual.liveProgress || p.visual.runningOnLockScreen || p.visual.followedSessions.includes(id);
const time = (iso: string | undefined, fallback: number): number => {
  const value = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
};

/** A finished or failed card stays on the Lock Screen this long after its end push (the app's LINGER_MS). */
export const LINGER_S = 120;

/** What a pushed card shows besides one session: its sub-agents, and whether the phone already runs its card. */
export interface PushedTree {
  /** The root's direct sub-agents, used for the counters. */
  children?: readonly SessionSummary[];
  descendantRunning?: boolean;
  dialogSince?: number | undefined;
  /** The phone holds an activity for this tree: finished and failed cards only ever update one. */
  live?: boolean;
}

/**
 * The content-state of a tree's card, as the app's `deriveState` (features/phone/live/plan.ts) shows it, cut to what
 * may cross the relay (D118, D121): ActivityKit content-state cannot be decrypted by the service extension, so it
 * carries generic step text, opaque ids, and counts and times, never titles, commands, plan steps or providers.
 */
export function pushedActivityState(
  session: SessionSummary,
  request: PermissionRequest | undefined,
  preferences: NotificationPreferences,
  now: number,
  tree: PushedTree = {},
): NativeActivityState | null {
  if (session.archived) return null;
  const choices = request && preferences.standard.approvalOnLockScreen ? approvalActions(request) : null;
  // Providers supply option IDs. Never send free-form labels or commands in ActivityKit state.
  const pair =
    choices && Object.values(choices).every((id) => /^[A-Za-z0-9_.:-]{1,256}$/.test(id)) ? choices : null;
  const base = { route: '' as const, host: '' as const, buttons: false };
  if (request && preferences.standard.approval) {
    return {
      ...base,
      kind: 'waiting',
      step: requestStatus(request),
      startedAt: time(request.createdAt, now),
      buttons: !!pair,
      ...(pair
        ? {
            request: {
              id: request.id,
              title: PUSHED_STEP.waiting,
              allowOptionId: pair.allowOptionId,
              denyOptionId: pair.denyOptionId,
              askedAt: time(request.createdAt, now),
            },
          }
        : {}),
    };
  }
  if (tree.dialogSince !== undefined && preferences.standard.approval)
    return { ...base, kind: 'waiting', step: PHONE_STATUS.questions, startedAt: tree.dialogSince };
  const children = tree.children ?? [];
  const startedAt = time(session.createdAt, now);
  const p = session.plan;
  const plan = p?.total ? { done: p.done, total: p.total, current: p.current } : undefined;
  if (running(session) || tree.descendantRunning || children.some(running)) {
    if (!goesLive(preferences, session.id)) return null;
    const done = children.filter((c) => INACTIVE_STATES.includes(c.state)).length;
    return {
      ...base,
      kind: 'working',
      step: PUSHED_STEP.working,
      startedAt,
      ...(plan?.current ? { plan } : {}),
      ...(children.length ? { agents: { working: children.length - done, done } } : {}),
      ...(session.toolCount ? { tools: session.toolCount } : {}),
    };
  }
  if (!tree.live) return null;
  const endedAt = inactiveSince(session) ?? time(session.loginNeededAt ?? session.usagePause?.at, now);
  const stopped = { ...base, startedAt, endedAt, ...(plan ? { plan } : {}) };
  if (session.state === 'login-needed')
    return { ...stopped, kind: 'failed', step: PUSHED_STEP.failed, failure: 'signIn' };
  if (session.state === 'paused' && session.usagePause) {
    const resetsAt = time(session.usagePause.resetsAt, Number.NaN);
    return {
      ...stopped,
      kind: 'failed',
      step: PUSHED_STEP.failed,
      failure: 'usageLimit',
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    };
  }
  if (session.state === 'error' || session.state === 'stopped')
    return { ...stopped, kind: 'failed', step: PUSHED_STEP.failed, failure: session.state };
  if (INACTIVE_STATES.includes(session.state))
    return { ...stopped, kind: 'finished', step: PUSHED_STEP.finished };
  return null;
}

/** A finished, failed or stopped card is the activity's last word: it goes out as the end push. */
const final = (state: NativeActivityState): boolean =>
  state.kind === 'finished' ||
  (state.kind === 'failed' && (state.failure === 'error' || state.failure === 'stopped'));

/** Keeps ActivityKit activities current while the native app is disconnected, using its registered push tokens. */
export class NativeActivityNotifier {
  #d: ActivityDeps;
  #sessions = new Map<string, SessionSummary>();
  #requests = new Map<string, PermissionRequest>();
  #spawns = new Map<string, string>();
  #dialogs = new Map<string, number>();
  #sent = new Map<string, { fingerprint: string; environment: NativePushRegistration['environment'] }>();
  #attention = new Set<string>();
  /** Counts the times nothing waited: a late answer to an earlier push must not silence a new question. */
  #periods = new Map<string, number>();
  #started = new Set<string>();
  #queues = new Map<string, Promise<void>>();
  /** Pending retries of an end, or of the summary push that has to ring. */
  #retries = new Map<string, { token: string; end: boolean; timer: NodeJS.Timeout }>();
  /** Cards with news that waits for more, and what each would show. */
  #gathering = new Map<string, { gather: Gather; fingerprint: string }>();
  #expiry: NodeJS.Timeout | undefined;
  #stopped = false;
  #lastUpdate = new Map<string, number>();
  #off: () => void;
  #now: () => number;

  constructor(deps: ActivityDeps) {
    this.#d = deps;
    this.#now = deps.now ?? Date.now;
    this.#off = deps.bus.onAny((topic, data) => this.#on(topic, data));
  }

  /** Sessions load before the notifier subscribes. Reconcile only cards the phone already holds. */
  restore(sessions: readonly SessionSummary[]): void {
    for (const session of sessions) this.#sessions.set(session.id, session);
    const keys = new Set(
      this.#d.devices.nativePushTargets().flatMap((t) => Object.keys(t.registration.activities)),
    );
    for (const key of keys) this.#sync(key);
  }

  dispose(): void {
    this.#off();
    this.#stopped = true;
    clearTimeout(this.#expiry);
    for (const { timer } of this.#retries.values()) clearTimeout(timer);
    this.#retries.clear();
    for (const { gather } of this.#gathering.values()) gather.cancel();
    this.#gathering.clear();
  }

  #on(topic: string, data: unknown): void {
    if (topic === 'session.created' || topic === 'session.updated') {
      const session = data as SessionSummary;
      this.#sessions.set(session.id, session);
      if (session.archived || session.state === 'stopped' || session.state === 'error')
        this.#dialogs.delete(session.id);
      this.#sync(this.#root(session.id));
    } else if (topic === 'session.removed') {
      const { sessionId } = data as { sessionId: string };
      const root = this.#root(sessionId);
      this.#sessions.delete(sessionId);
      this.#requests.delete(sessionId);
      this.#dialogs.delete(sessionId);
      this.#sync(root);
    } else if (topic === 'native.attention') {
      const { sessionId, dialog } = data as NativeAttention;
      if (!!dialog === this.#dialogs.has(sessionId)) return;
      if (dialog) this.#dialogs.set(sessionId, this.#now());
      else this.#dialogs.delete(sessionId);
      this.#sync(this.#root(sessionId));
    } else if (topic === 'permission.requested') {
      const request = data as PermissionRequest;
      this.#requests.set(request.sessionId, request);
      this.#sync(this.#root(request.sessionId));
    } else if (topic === 'permission.resolved') {
      const resolution = data as PermissionResolution;
      if (this.#requests.get(resolution.sessionId)?.id !== resolution.requestId) return;
      this.#requests.delete(resolution.sessionId);
      this.#sync(this.#root(resolution.sessionId));
    } else if (topic === 'hub.spawnRequested') {
      const r = data as SpawnRequest;
      if (r.state === 'queued') this.#spawns.delete(r.id);
      else this.#spawns.set(r.id, r.parentSessionId);
      this.#sync(this.#root(r.parentSessionId));
    } else if (topic === 'hub.spawnResolved') {
      const id = (data as SpawnResolution).requestId;
      const parent = this.#spawns.get(id);
      this.#spawns.delete(id);
      if (parent) this.#sync(this.#root(parent));
    } else if (topic === 'devices.changed') {
      const ids = new Set([...this.#requests.keys()].map((id) => this.#root(id)));
      const targets = this.#d.devices.nativePushTargets();
      if (targets.some((t) => t.registration.summary)) ids.add(SUMMARY_KEY);
      for (const id of this.#dialogs.keys()) ids.add(this.#root(id));
      for (const session of this.#sessions.values()) if (running(session)) ids.add(this.#root(session.id));
      for (const { registration } of this.#d.devices.nativePushTargets()) {
        for (const id of Object.keys(registration.activities)) ids.add(id);
      }
      for (const key of this.#sent.keys()) {
        const separator = key.indexOf(':');
        const deviceId = key.slice(0, separator);
        const id = key.slice(separator + 1);
        if (this.#d.devices.get(deviceId)?.nativePush?.environment !== this.#sent.get(key)?.environment) {
          this.#lastUpdate.delete(key);
          this.#sent.delete(key);
          this.#started.delete(key);
        } else ids.add(id);
      }
      if (targets.length && targets.every((t) => t.registration.summary)) this.#sync(SUMMARY_KEY);
      else for (const id of ids) this.#sync(id);
    }
  }

  /** One activity per session tree, keyed by its root (as the app keys them). */
  #root(sessionId: string): string {
    let id = sessionId;
    for (let hops = 0; hops < 32; hops++) {
      const parent = this.#sessions.get(id)?.parentId;
      if (!parent || !this.#sessions.has(parent)) break;
      id = parent;
    }
    return id;
  }

  /** The tree's oldest pending request: a sub-agent's approval takes its root's card. */
  #treeRequest(rootId: string): PermissionRequest | undefined {
    let oldest: PermissionRequest | undefined;
    for (const [sessionId, request] of this.#requests)
      if (this.#root(sessionId) === rootId && (!oldest || request.createdAt < oldest.createdAt))
        oldest = request;
    return oldest;
  }

  /** Finished and failed chats leave the summary by time alone, without a bus event. */
  #scheduleExpiry(): void {
    clearTimeout(this.#expiry);
    const now = this.#now();
    let next = Infinity;
    for (const session of this.#sessions.values()) {
      const expires = (inactiveSince(session) || 0) + SUMMARY_LINGER_MS;
      if (!session.archived && expires > now) next = Math.min(next, expires);
    }
    if (next === Infinity) return;
    this.#expiry = setTimeout(() => this.#sync(SUMMARY_KEY), Math.min(next - now, SUMMARY_LINGER_MS));
    this.#expiry.unref();
  }

  /** Works out what every card should show. Only a call for one device sends it; the others wait for more news. */
  #sync(sessionId: string, device?: string, attempt = 0): void {
    const targets = this.#d.devices.nativePushTargets();
    if (!targets.length) return;
    if (targets.some((t) => t.registration.summary)) this.#scheduleExpiry();
    const live = this.#d.connectedDeviceIds();
    const session = this.#sessions.get(sessionId);
    const children = [...this.#sessions.values()].filter((s) => s.parentId === sessionId && !s.archived);
    const descendantRunning =
      session &&
      !running(session) &&
      [...this.#sessions.values()].some((s) => !s.archived && running(s) && this.#root(s.id) === sessionId);
    const dialogSince = [...this.#dialogs].find(([id]) => this.#root(id) === sessionId)?.[1];
    for (const target of targets) {
      if (device && target.deviceId !== device) continue;
      if (target.registration.summary) {
        const key = target.deviceId + ':' + SUMMARY_KEY;
        const state = liveSummary(
          [...this.#sessions.values()],
          new Set([...this.#requests.keys(), ...this.#dialogs.keys(), ...this.#spawns.values()]),
          this.#d.devices.notificationPreferences(target.deviceId),
          this.#now(),
        );
        if (live.has(target.deviceId)) {
          // A client that follows the questions already saw this one. Do not ring again at handoff.
          if (state?.kind !== 'waiting') this.#quiet(key);
          else if (QUESTION_TOPICS.every((topic) => this.#d.connectedDeviceIds(topic).has(target.deviceId)))
            this.#attention.add(key);
          this.#sent.delete(key);
          this.#started.delete(key);
          continue;
        }
        // This update may be superseded by the next question before it is sent: that one still has to ring.
        if (state?.kind !== 'waiting') this.#quiet(key);
        const retry = this.#retries.get(key);
        if (retry) {
          if (
            retry.end &&
            retry.token === target.registration.activities[SUMMARY_KEY] &&
            (!state || final(state))
          )
            continue;
          clearTimeout(retry.timer);
          this.#retries.delete(key);
        }
        if (device) this.#enqueue(target.deviceId, target.registration, SUMMARY_KEY, state, attempt);
        else this.#later(target.deviceId, target.registration, SUMMARY_KEY, state);
        continue;
      }
      if (live.has(target.deviceId)) continue;
      if (
        !session &&
        !this.#sent.has(`${target.deviceId}:${sessionId}`) &&
        !target.registration.activities[sessionId]
      )
        continue;
      const state = session
        ? pushedActivityState(
            session,
            this.#treeRequest(sessionId),
            this.#d.devices.notificationPreferences(target.deviceId),
            this.#now(),
            {
              children,
              dialogSince,
              descendantRunning: !!descendantRunning,
              live:
                Object.hasOwn(target.registration.activities, sessionId) ||
                this.#sent.has(`${target.deviceId}:${sessionId}`),
            },
          )
        : null;
      const key = `${target.deviceId}:${sessionId}`;
      const retry = this.#retries.get(key);
      if (retry) {
        // Unrelated device events must not restart the backoff for this same end.
        if (retry.token === target.registration.activities[sessionId] && (!state || final(state))) continue;
        clearTimeout(retry.timer);
        this.#retries.delete(key);
      }
      if (device) this.#enqueue(target.deviceId, target.registration, sessionId, state, attempt);
      else this.#later(target.deviceId, target.registration, sessionId, state);
    }
  }

  /** The push is worked out again when it goes out, so it shows where things stand by then. */
  #later(
    deviceId: string,
    registration: NativePushRegistration,
    sessionId: string,
    state: NativeActivityState | null,
  ): void {
    const key = `${deviceId}:${sessionId}`;
    const fingerprint = fingerprintOf(registration.activities[sessionId], state);
    const waiting = this.#gathering.get(key);
    if (waiting) {
      if (waiting.fingerprint === fingerprint) return;
      waiting.fingerprint = fingerprint;
      waiting.gather.add();
      return;
    }
    if (state && !this.#rings(key, state) && this.#sent.get(key)?.fingerprint === fingerprint) return;
    const gather = new Gather(() => {
      this.#gathering.delete(key);
      this.#sync(sessionId, deviceId);
    }, this.#d.gather);
    this.#gathering.set(key, { gather, fingerprint });
    gather.add();
  }

  #rings(key: string, state: NativeActivityState | null): boolean {
    return !!state?.summary && state.kind === 'waiting' && !this.#attention.has(key);
  }

  /** Nothing waits (any more): the next question rings. */
  #quiet(key: string): void {
    this.#attention.delete(key);
    this.#periods.set(key, (this.#periods.get(key) ?? 0) + 1);
  }

  #enqueue(
    deviceId: string,
    registration: NativePushRegistration,
    sessionId: string,
    state: NativeActivityState | null,
    attempt: number,
  ): void {
    const key = `${deviceId}:${sessionId}`;
    const previous = this.#queues.get(key) ?? Promise.resolve();
    // Newer queued progress supersedes older progress, especially when an end is waiting.
    const current = (): boolean => !this.#stopped && this.#queues.get(key) === next;
    const next: Promise<void> = previous
      .then(() =>
        current() ? this.#apply(key, registration, sessionId, state, attempt, current) : undefined,
      )
      .catch(() => {});
    this.#queues.set(key, next);
    void next.then(() => {
      if (this.#queues.get(key) === next) this.#queues.delete(key);
    });
  }

  async #apply(
    key: string,
    registration: NativePushRegistration,
    sessionId: string,
    state: NativeActivityState | null,
    attempt: number,
    current: () => boolean,
  ): Promise<void> {
    const [deviceId] = key.split(':') as [string];
    if (
      !this.#d.devices.canDeliverNative(deviceId, registration) ||
      this.#d.connectedDeviceIds().has(deviceId)
    )
      return;
    const token = Object.hasOwn(registration.activities, sessionId)
      ? registration.activities[sessionId]
      : undefined;
    const fingerprint = fingerprintOf(token, state);
    const rings = this.#rings(key, state);
    if (state && !rings && this.#sent.get(key)?.fingerprint === fingerprint) return;
    if (!state && !token) {
      this.#lastUpdate.delete(key);
      this.#sent.delete(key);
      this.#started.delete(key);
      return;
    }

    let event: NativeActivityPush['event'];
    let targetToken: string;
    if (!state || final(state)) {
      if (!token) return;
      event = 'end';
      targetToken = token;
    } else if (token) {
      event = 'update';
      targetToken = token;
    } else {
      // Only working and waiting cards start; the others only ever update a card the phone holds.
      if (state.kind !== 'working' && state.kind !== 'waiting') return;
      if (!registration.pushToStartToken || this.#started.has(key)) return;
      event = 'start';
      targetToken = registration.pushToStartToken;
    }
    // An ended card must not keep an actionable approval during its dismissal delay.
    const contentState: NativeActivityState = state ?? {
      kind: 'failed',
      step: PUSHED_STEP.failed,
      failure: 'stopped',
      endedAt: this.#now(),
      startedAt: this.#now(),
      route: '' as const,
      host: '' as const,
      buttons: false,
    };
    const request: NativeActivityPush = {
      version: 1,
      kind: 'activity',
      deviceToken: targetToken,
      registrationToken: registration.deviceToken,
      environment: registration.environment,
      event,
      contentState,
      ...(rings ? { notify: true } : {}),
      ...(event === 'start'
        ? {
            attributes: {
              key: sessionId,
              sessionId,
              title: APP_NAME,
              repo: '' as const,
              provider: '' as const,
            },
          }
        : {}),
      timestamp: Math.floor(this.#now() / 1000),
      ...(event === 'end' ? { dismissalDate: Math.floor(this.#now() / 1000) + (state ? LINGER_S : 2) } : {}),
      topic: sessionId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64),
    };
    // A finish may be the last event for hours. Retry outside the queue so a resumed turn can
    // update immediately. Re-plan from current sessions and tokens each time, including dismissal.
    // The summary push that rings replaces the per-chat alert, so it must not be lost either.
    const retryPush = () => {
      // Five-minute intervals after the initial burst cover roughly eight hours in total.
      if ((event !== 'end' && !request.notify) || !current() || attempt >= 100) return;
      const wait = [1000, 3000, 15_000, 60_000][attempt] ?? 300_000;
      const timer = setTimeout(() => {
        this.#retries.delete(key);
        if (
          event !== 'end' ||
          this.#d.devices.get(deviceId)?.nativePush?.activities[sessionId] === targetToken
        )
          this.#sync(sessionId, deviceId, attempt + 1);
      }, wait);
      timer.unref();
      this.#retries.set(key, { token: targetToken, end: event === 'end', timer });
    };
    try {
      const sender = await this.#d.sender();
      // ActivityKit orders pushes by whole seconds. A quick finish must outrank the last progress push.
      if (event === 'end' || state?.summary) {
        const last = this.#lastUpdate.get(key);
        if (last !== undefined && last >= request.timestamp) request.timestamp = last + 1;
      }
      if (
        !current() ||
        this.#d.connectedDeviceIds().has(deviceId) ||
        !this.#d.devices.canDeliverNative(deviceId, registration) ||
        (event !== 'start' && registration.activities[sessionId] !== targetToken)
      )
        return;
      const period = this.#periods.get(key);
      const result = await sender.sendActivity(registration, request);
      // A permission save pauses new sends. It cannot undo delivery to the same registration.
      if (this.#d.devices.get(deviceId)?.nativePush !== registration) return;
      if (result.ok && request.notify && this.#periods.get(key) === period) this.#attention.add(key);
      if (result.revoked) {
        this.#lastUpdate.delete(key);
        this.#sent.delete(key);
        this.#started.delete(key);
        await this.#d.devices.dropNativePush(deviceId, registration);
        return;
      }
      if (result.gone || (result.ok && event === 'end')) {
        this.#lastUpdate.delete(key);
        this.#sent.delete(key);
        this.#started.delete(key);
        if (event === 'start') {
          if (registration.pushToStartToken === targetToken)
            await this.#d.devices.dropNativePushToStart(deviceId);
        } else if (registration.activities[sessionId] === targetToken) {
          await this.#d.devices.setNativeActivity(deviceId, sessionId, null);
        }
      }
      if (!result.ok) {
        const status = result.apnsStatus ?? result.status;
        if (status === 429 || status >= 500) retryPush();
        this.#d.log.warn('Live Activity push refused', {
          event,
          attempt,
          status: result.status,
          apnsStatus: result.apnsStatus,
          device: deviceId,
        });
        return;
      }
      if (state && event !== 'end') {
        this.#lastUpdate.set(key, request.timestamp);
        this.#sent.set(key, { fingerprint, environment: registration.environment });
        if (event === 'start') this.#started.add(key);
      }
    } catch (error) {
      if (this.#stopped) return;
      // A start with an unknown outcome may have arrived: another one would add a second card.
      if (event !== 'start') retryPush();
      this.#d.log.warn('Live Activity push failed', {
        event,
        attempt,
        device: deviceId,
        error: String(error),
      });
    }
  }
}
