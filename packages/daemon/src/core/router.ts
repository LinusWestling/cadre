import {
  type ClientRole,
  type ConnectScope,
  isConnectMethod,
  isMethodName,
  METHODS,
  type MethodName,
  type MethodResult,
  type ParsedParams,
  type RpcError,
} from '@aieditor/shared';
import { RpcFailure } from './errors.ts';
import type { Logger } from './log.ts';

/** Who is calling. Handlers use it for audit and to tell desktop from phone answers. */
export interface CallerInfo {
  role: ClientRole;
  clientId: string;
  deviceId?: string;
  /** Set only by the authenticated outbound Connect adapter, never inferred from request fields. */
  connect?: AbortSignal;
  /**
   * Connect only: what this caller may do right now, re-read per request so an expiring entitlement takes effect
   * mid-socket. Absent means the reviewed restricted allowlist.
   */
  connectScope?: () => ConnectScope;
}

export type Handler<M extends MethodName> = (
  params: ParsedParams<M>,
  caller: CallerInfo,
) => Promise<MethodResult<M>> | MethodResult<M>;

type AnyHandler = (params: unknown, caller: CallerInfo) => unknown;

/**
 * Dispatches RPC requests. Order of checks is fixed and security-relevant:
 * known method → role allowed (`access`) → params validated by the shared zod schema → handler.
 */
export class Router {
  #handlers = new Map<MethodName, AnyHandler>();
  #log: Logger;

  constructor(log: Logger) {
    this.#log = log;
  }

  register<M extends MethodName>(method: M, handler: Handler<M>): void {
    if (this.#handlers.has(method)) throw new Error(`handler for ${method} registered twice`);
    this.#handlers.set(method, handler as AnyHandler);
  }

  has(method: MethodName): boolean {
    return this.#handlers.has(method);
  }

  async dispatch(
    method: string,
    params: unknown,
    caller: CallerInfo,
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: RpcError }> {
    try {
      if (!isMethodName(method)) throw new RpcFailure('not_found', `unknown method ${method}`);
      if (caller.connect) {
        // Revocation, role and pairing hold in every scope; only the Connect-only allowlist is scope-dependent.
        const scope = caller.connectScope?.() ?? 'restricted';
        if (
          caller.connect.aborted ||
          caller.role !== 'device' ||
          !caller.deviceId ||
          !isConnectMethod(method, scope)
        )
          throw new RpcFailure('forbidden', 'Use the desktop for this action.');
      }
      const def = METHODS[method];
      if (def.access === 'desktop' && caller.role !== 'desktop') {
        throw new RpcFailure('forbidden', `${method} is only available on the desktop`);
      }
      const parsed = def.params.safeParse(params ?? {});
      if (!parsed.success) {
        // Name the first bad field so the toast says what is wrong (e.g. a message over the size limit).
        const first = parsed.error.issues[0];
        const where = first?.path.length ? `${first.path.map(String).join('.')}: ` : '';
        const detail = first ? ` (${where}${first.message})` : '';
        throw new RpcFailure('bad_request', `invalid params${detail}`, parsed.error.issues.slice(0, 5));
      }
      const handler = this.#handlers.get(method);
      if (!handler) throw new RpcFailure('not_implemented', `${method} is not implemented yet`);
      const result = await handler(parsed.data, caller);
      return { ok: true, result: result ?? null };
    } catch (e) {
      if (e instanceof RpcFailure) return { ok: false, error: e.toRpcError() };
      if (!caller.connect) this.#log.error('handler crashed', { method, error: String(e) });
      return { ok: false, error: { code: 'internal', message: 'internal error' } };
    }
  }
}
