import type { Readable, Writable } from 'node:stream';

/** A JSON-RPC 2.0 error raised by the peer (or sent back to it). */
export class JsonRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

type RequestHandler = (method: string, params: unknown) => Promise<unknown>;
type NotificationHandler = (method: string, params: unknown) => void;

const MAX_LINE = 64 * 1024 * 1024;

/**
 * Newline-delimited JSON-RPC 2.0 peer over a child's stdio (ACP v1 transport).
 * Requests go both ways: we call the agent, and the agent calls us (request_permission).
 */
export class JsonRpcPeer {
  #out: Writable;
  #nextId = 1;
  #pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #onRequest: RequestHandler = async (method) => {
    throw new JsonRpcError(-32601, `method not found: ${method}`);
  };
  #onNotification: NotificationHandler = () => {};
  #closed: Error | null = null;
  #buf = '';
  /** Called with every malformed line (logged by the owner; never crashes the daemon). */
  onProtocolError: (detail: string) => void = () => {};

  constructor(input: Readable, output: Writable) {
    this.#out = output;
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => this.#feed(chunk));
    input.on('end', () => this.close(new Error('agent closed stdout')));
    output.on('error', (e) => this.close(e));
  }

  onRequest(h: RequestHandler): void {
    this.#onRequest = h;
  }
  onNotification(h: NotificationHandler): void {
    this.#onNotification = h;
  }

  /** onResult runs inline before any subsequent notification in the same stdout chunk. */
  request<T = unknown>(method: string, params: unknown, onResult?: () => void): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, {
        resolve: (value) => {
          try {
            onResult?.();
            resolve(value as T);
          } catch (error) {
            reject(error);
          }
        },
        reject,
      });
      this.#send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.#closed) return;
    this.#send({ jsonrpc: '2.0', method, params });
  }

  /** Fail every pending call. Idempotent. */
  close(reason: Error): void {
    if (this.#closed) return;
    this.#closed = reason;
    for (const p of this.#pending.values()) p.reject(reason);
    this.#pending.clear();
  }

  get closed(): boolean {
    return this.#closed !== null;
  }

  #send(msg: unknown): void {
    try {
      this.#out.write(`${JSON.stringify(msg)}\n`);
    } catch (e) {
      this.close(e as Error);
    }
  }

  #feed(chunk: string): void {
    this.#buf += chunk;
    if (this.#buf.length > MAX_LINE) {
      this.onProtocolError('line too long');
      this.#buf = '';
      return;
    }
    let nl = this.#buf.indexOf('\n');
    while (nl >= 0) {
      const line = this.#buf.slice(0, nl).trim();
      this.#buf = this.#buf.slice(nl + 1);
      if (line) this.#handleLine(line);
      nl = this.#buf.indexOf('\n');
    }
  }

  #handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      this.onProtocolError(`not JSON: ${line.slice(0, 200)}`);
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const hasId = 'id' in msg && msg.id !== null && msg.id !== undefined;
    if (typeof msg.method === 'string') {
      if (hasId) void this.#answer(msg.id as number | string, msg.method, msg.params);
      else {
        try {
          this.#onNotification(msg.method, msg.params);
        } catch (e) {
          this.onProtocolError(`notification handler failed: ${String(e)}`);
        }
      }
      return;
    }
    if (hasId) {
      const p = this.#pending.get(msg.id as number | string);
      if (!p) return;
      this.#pending.delete(msg.id as number | string);
      if (msg.error && typeof msg.error === 'object') {
        const err = msg.error as { code?: number; message?: string; data?: unknown };
        p.reject(new JsonRpcError(err.code ?? -32603, err.message ?? 'error', err.data));
      } else p.resolve(msg.result);
    }
  }

  async #answer(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.#onRequest(method, params);
      this.#send({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (e) {
      const err = e instanceof JsonRpcError ? e : new JsonRpcError(-32603, 'internal error');
      this.#send({ jsonrpc: '2.0', id, error: { code: err.code, message: err.message, data: err.data } });
    }
  }
}
