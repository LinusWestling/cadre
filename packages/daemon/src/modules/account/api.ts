import { ACCOUNT_WAYS, type AccountWay } from '@aieditor/shared';
import { z } from 'zod';

export const ACCOUNT_ORIGIN = 'https://account.norrbits.com';
const TIMEOUT_MS = 10_000;
/** Every answer is a few hundred bytes. */
const MOST_BYTES = 16 * 1024;

/** What the service hands out: 80 characters of base64url. */
export const ticket = z.string().regex(/^[A-Za-z0-9_-]{80}$/);
/** All of an account that this computer keeps and shows. */
export const view = z.object({ email: z.string().min(1), way: z.enum(ACCOUNT_WAYS) });
export type View = { email: string; way: AccountWay };
const account = view.extend({ user: z.string().regex(/^[A-Za-z0-9_-]{22}$/) });

/** `status` 0: no answer, or not in time. `body` is null unless it was JSON. */
export interface Answer {
  status: number;
  type: string | null;
  body: unknown;
}

/** Only our own JSON counts. A hotel's sign-in page or a proxy can answer with any status. */
const ours = ({ type }: Answer) => type?.split(';')[0]?.trim().toLowerCase() === 'application/json';

/** What the answer about a session means. Only the service's own 401 ends it. */
export function readAccount(answer: Answer): View | 'out' | 'keep' {
  if (!ours(answer)) return 'keep';
  if (answer.status === 200)
    return account.transform(({ email, way }) => ({ email, way })).safeParse(answer.body).data ?? 'keep';
  const refusal = z.object({ error: z.literal('session') }).safeParse(answer.body);
  return answer.status === 401 && refusal.success ? 'out' : 'keep';
}

/** A session can arrive in an answer that is otherwise unusable. Then somebody has to end it. */
export function readGrant(answer: Answer): { session?: string; view?: View } {
  if (!ours(answer) || answer.status !== 200) return {};
  const session = z.object({ session: ticket }).safeParse(answer.body).data?.session;
  const shown = readAccount(answer);
  return { session, ...(typeof shown === 'object' ? { view: shown } : {}) };
}

/** Whether the public list of open apps names this one. Undefined: no usable list. */
export function readOpen(answer: Answer, client: string): boolean | undefined {
  const list = z.object({ v: z.literal(1), open: z.record(z.string(), z.array(z.string())) });
  const open = ours(answer) && answer.status === 200 ? list.safeParse(answer.body).data?.open : undefined;
  return open && Object.hasOwn(open, client) ? open[client]!.length > 0 : open && false;
}

async function bounded(response: Response): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MOST_BYTES) return null;
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

/** The calls to the account service. Each is sent once. No state, no logs, and no error that could carry a secret. */
export class AccountApi {
  readonly #request: typeof fetch;
  readonly #origin: string;
  constructor(request: typeof fetch = fetch, origin = ACCOUNT_ORIGIN) {
    this.#request = request;
    this.#origin = origin;
  }

  async #ask(path: string, signal: AbortSignal, init: RequestInit): Promise<Answer> {
    try {
      const response = await this.#request(`${this.#origin}${path}`, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      const { status } = response;
      const type = response.headers.get('content-type');
      try {
        return { status, type, body: await bounded(response) };
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { status, type, body: null };
      }
    } catch {
      return { status: 0, type: null, body: null };
    }
  }

  #post(path: string, body: object, signal: AbortSignal, session?: string): Promise<Answer> {
    return this.#ask(`/api${path}`, signal, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session ? { Authorization: `Bearer ${session}` } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  /** The page where the person signs in. It gets the hash of the verifier, never the verifier. */
  loginUrl(fields: { client: string; system: string; redirect: string; challenge: string; state: string }) {
    return `${this.#origin}/login?${new URLSearchParams(fields)}`;
  }

  token = (
    grant: { client: string; redirect: string; code: string; verifier: string },
    signal: AbortSignal,
  ) => this.#post('/token', grant, signal);
  account = (session: string, signal: AbortSignal) => this.#post('/account', {}, signal, session);
  end = (session: string, signal: AbortSignal) => this.#post('/session/end', {}, signal, session);
  accounts = (signal: AbortSignal) => this.#ask('/accounts.json', signal, { method: 'GET' });
}
