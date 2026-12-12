import type { PermissionRequest } from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import type { EventBus } from '../../core/events.ts';
import type { BackendSink } from '../agents/backend.ts';
import type { PromptSource } from './registry.ts';

type GoneOutcome = Parameters<BackendSink['permissionGone']>[1];

/** Open permission requests of all sessions (the approval queue) and their permission.* events. */
export class Approvals {
  #bus: EventBus;
  #perms = new Map<string, PermissionRequest>();

  constructor(bus: EventBus) {
    this.#bus = bus;
  }

  list(sessionId?: string): PermissionRequest[] {
    return [...this.#perms.values()]
      .filter((p) => (sessionId ? p.sessionId === sessionId : true))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** A backend asks. */
  add(req: PermissionRequest): void {
    this.#perms.set(req.id, req);
    this.#bus.emit('permission.requested', req);
  }

  /** The backend withdrew a request (answered in the terminal, turn ended, CLI exited). */
  gone(requestId: string, outcome: GoneOutcome): void {
    const p = this.#perms.get(requestId);
    if (!p) return;
    this.#perms.delete(requestId);
    this.#bus.emit('permission.resolved', {
      requestId,
      sessionId: p.sessionId,
      outcome,
      by: outcome === 'answered-elsewhere' ? 'terminal' : 'agent',
    });
  }

  /** A hub question was answered by a user or withdrawn by the daemon. */
  resolveHubQuestion(requestId: string, by?: PromptSource, optionId?: string): void {
    const p = this.#perms.get(requestId);
    if (!p?.limitRaise || p.source !== 'hub') return;
    if (by && optionId) {
      this.answered(p, optionId, by);
    } else {
      this.#perms.delete(requestId);
      this.#bus.emit('permission.resolved', {
        requestId,
        sessionId: p.sessionId,
        outcome: 'cancelled',
        by: 'daemon',
      });
    }
  }

  /** The daemon drops a session's open requests (archive, close). */
  cancel(sessionId: string): void {
    for (const p of this.list(sessionId)) {
      this.#perms.delete(p.id);
      this.#bus.emit('permission.resolved', {
        requestId: p.id,
        sessionId,
        outcome: 'cancelled',
        by: 'daemon',
      });
    }
  }

  /** The open request an answer is for; refuses an unknown request or option. */
  open(requestId: string, optionId: string): PermissionRequest {
    const p = this.#perms.get(requestId);
    if (!p) return fail('not_found', 'this request was already answered');
    if (p.limitRaise) return fail('forbidden', 'only the user can answer this limit question in the app');
    if (!p.options.some((o) => o.id === optionId)) fail('bad_request', 'unknown option');
    return p;
  }

  /** Forget a request nobody can answer any more (its agent stopped). */
  drop(requestId: string): void {
    this.#perms.delete(requestId);
  }

  /** The agent took the answer. */
  answered(p: PermissionRequest, optionId: string, by: PromptSource | 'agent'): void {
    this.#perms.delete(p.id);
    this.#bus.emit('permission.resolved', {
      requestId: p.id,
      sessionId: p.sessionId,
      outcome: 'selected',
      optionId,
      by,
    });
  }
}
