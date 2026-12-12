import { randomUUID } from 'node:crypto';
import {
  type HubLimit,
  type HubToolInput,
  type LimitRaiseDecision,
  type LimitRaisePending,
  MAX_SESSION_LIMIT,
  type PermissionRequest,
  type ProviderId,
  type SessionLimitOverride,
  type SessionSummary,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { HubToolError } from './error.ts';
import { DONE_STATES } from './reports.ts';
import type { HubDeps } from './service.ts';
import { raceTimeout } from './wait.ts';

type UserRole = 'desktop' | 'device';

interface Pending {
  question: PermissionRequest & { limitRaise: NonNullable<PermissionRequest['limitRaise']> };
  result: LimitRaisePending;
  decided: Promise<LimitRaiseDecision>;
  resolve: (decision: LimitRaiseDecision) => void;
}

const MAX_DECIDED = 200;

export class HubLimitOverrides {
  readonly #deps: HubDeps;
  readonly #pending = new Map<string, Pending>();
  readonly #decided = new Map<string, { sessionId: string; result: LimitRaiseDecision }>();
  readonly #overrides = new Map<string, Map<HubLimit, number>>();

  constructor(deps: HubDeps) {
    this.#deps = deps;
  }

  #base(limit: HubLimit): number | undefined {
    const limits = this.#deps.limits();
    switch (limit) {
      case 'perParent':
        return limits.maxRunningChildren;
      case 'tree':
        return limits.maxRunningTotal;
      case 'globalSubagents':
        return limits.maxActive;
      default:
        return this.#deps.providerCap?.(limit.slice('provider:'.length) as ProviderId);
    }
  }

  /** Per-parent raises cover direct children. Other raises cover spawns throughout that parent's subtree. */
  value(parentId: string, limit: HubLimit): number | undefined {
    let value = this.#base(limit);
    if (value === undefined) return undefined;
    for (let s = this.#deps.sessions.get(parentId); s; s = this.#deps.sessions.get(s.parentId ?? '')) {
      if (!s.archived && !DONE_STATES.includes(s.state)) {
        value = Math.max(value, this.#overrides.get(s.id)?.get(limit) ?? value);
      }
      if (limit === 'perParent' || !s.parentId) break;
    }
    return value;
  }

  request(caller: SessionSummary, input: HubToolInput<'request_limit_raise'>): LimitRaisePending {
    const existing = this.#pending.get(caller.id);
    if (existing) return existing.result;
    if (caller.archived || DONE_STATES.includes(caller.state))
      throw new HubToolError('your session has ended');
    const current = this.value(caller.id, input.limit);
    if (current === undefined) throw new HubToolError('this limit is unlimited');
    if (current > MAX_SESSION_LIMIT) {
      throw new HubToolError(`this limit exceeds the session override maximum of ${MAX_SESSION_LIMIT}`);
    }

    const id = randomUUID();
    const question: Pending['question'] = {
      id,
      sessionId: caller.id,
      title: 'Raise a sub-agent limit for this session',
      kind: 'question',
      source: 'hub',
      options: [],
      detail: {},
      limitRaise: { ...input, current, provider: caller.provider },
      createdAt: new Date().toISOString(),
    };
    const result = { status: 'pending', request_id: id } as const;
    let resolve!: Pending['resolve'];
    const decided = new Promise<LimitRaiseDecision>((done) => {
      resolve = done;
    });
    this.#pending.set(caller.id, { question, result, decided, resolve });
    try {
      this.#deps.sessions.addHubQuestion(question);
    } catch (error) {
      this.#pending.delete(caller.id);
      throw error;
    }
    return result;
  }

  wait(sessionId: string, requestId: string, waitS: number, signal?: AbortSignal) {
    const decided = this.#decided.get(requestId);
    if (decided?.sessionId === sessionId) return decided.result;
    const pending = this.#pending.get(sessionId);
    if (pending?.question.id === requestId) {
      return raceTimeout<LimitRaiseDecision | LimitRaisePending>(
        pending.decided,
        waitS * 1000,
        signal,
        () => pending.result,
      );
    }
    return undefined;
  }

  respond(requestId: string, value: number | null, by: UserRole): LimitRaiseDecision {
    const pending = [...this.#pending.values()].find((p) => p.question.id === requestId);
    if (!pending) return fail('not_found', 'this question was already answered or withdrawn');
    const {
      sessionId,
      limitRaise: { limit, current },
    } = pending.question;
    const session = this.#deps.sessions.get(sessionId);
    if (!session || session.archived || DONE_STATES.includes(session.state)) {
      return fail('conflict', 'the session has ended');
    }
    let result: LimitRaiseDecision = { applied: false };
    if (value !== null) {
      const effective = this.value(sessionId, limit);
      if (effective === undefined) return fail('conflict', 'this limit is now unlimited');
      const minimum = Math.max(effective, current);
      if (minimum > MAX_SESSION_LIMIT)
        return fail('conflict', 'the cap now exceeds the session override maximum');
      if (!Number.isInteger(value) || value < minimum || value > MAX_SESSION_LIMIT) {
        return fail('bad_request', `enter a whole number from ${minimum} to ${MAX_SESSION_LIMIT}`);
      }
      const overrides = this.#overrides.get(sessionId) ?? new Map<HubLimit, number>();
      overrides.set(limit, value);
      this.#overrides.set(sessionId, overrides);
      result = { applied: true, value };
    }
    this.#settle(pending, result);
    this.#deps.sessions.resolveHubQuestion(requestId, by, result.applied ? 'apply' : 'keep');
    if (result.applied)
      this.#deps.bus.emit('hub.limitOverride.updated', { sessionId, limit, value: result.value });
    return result;
  }

  list(sessionId: string): SessionLimitOverride[] {
    return [...(this.#overrides.get(sessionId) ?? [])].map(([limit, value]) => ({ sessionId, limit, value }));
  }

  reset(sessionId: string, limit: HubLimit) {
    const entries = this.#overrides.get(sessionId);
    if (!entries?.delete(limit)) return;
    if (!entries.size) this.#overrides.delete(sessionId);
    this.#deps.bus.emit('hub.limitOverride.removed', { sessionId, limit });
  }

  /** The registry withdrew the question while stopping the session. */
  questionGone(sessionId: string, requestId: string) {
    const p = this.#pending.get(sessionId);
    if (p?.question.id === requestId) this.#settle(p, { applied: false });
  }

  sessionEnded(sessionId: string) {
    const pending = this.#pending.get(sessionId);
    if (pending) {
      this.#settle(pending, { applied: false });
      this.#deps.sessions.resolveHubQuestion(pending.question.id);
    }
    for (const limit of this.#overrides.get(sessionId)?.keys() ?? []) this.reset(sessionId, limit);
  }

  dispose() {
    for (const sessionId of new Set([...this.#pending.keys(), ...this.#overrides.keys()])) {
      this.sessionEnded(sessionId);
    }
  }

  #settle(pending: Pending, result: LimitRaiseDecision) {
    const { id, sessionId } = pending.question;
    this.#pending.delete(sessionId);
    this.#decided.set(id, { sessionId, result });
    if (this.#decided.size > MAX_DECIDED) {
      const oldest = this.#decided.keys().next();
      if (!oldest.done) this.#decided.delete(oldest.value);
    }
    pending.resolve(result);
  }
}
