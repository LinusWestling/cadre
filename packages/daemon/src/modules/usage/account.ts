import { spawn } from 'node:child_process';
import type { ResolvedLaunch } from '../agents/launch.ts';
import { readAcpUsage } from './acp.ts';
import { readMiniMaxAccount } from './minimax.ts';
import { isObj, num, toIso, type UsageReport } from './report.ts';

/**
 * Plan limits of the signed-in account, asked from the CLI itself (no model call; the CLI keeps its
 * own token). Codex: `codex app-server`, `account/rateLimits/read`. Kimi: `kimi web --json`, a
 * loopback server with a one-run bearer token, `GET /api/v1/oauth/usage`. MiniMax: `mcode /usage`
 * in a private PTY. Each read starts one short-lived process and stops it.
 */
export const ACCOUNT_BACKEND = { codex: 'codex-acp', kimi: 'kimi-acp', minimax: 'minimax-acp' } as const;
export type AccountProvider = keyof typeof ACCOUNT_BACKEND;

const TIMEOUT_MS = 15_000;

export type LaunchFor = (provider: AccountProvider) => ResolvedLaunch | null;

export function readAccountUsage(
  provider: AccountProvider,
  launch: ResolvedLaunch,
  opts: { cwd: string; signal: AbortSignal; timeoutMs?: number },
): Promise<UsageReport | null> {
  if (provider === 'minimax')
    return readMiniMaxAccount(launch, { ...opts, timeoutMs: opts.timeoutMs ?? 25_000 });
  return new Promise((resolve) => {
    if (opts.signal.aborted) return resolve(null);
    const child = spawn(launch.command, launch.args, {
      cwd: opts.cwd,
      env: { ...launch.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let done = false;
    const finish = (report: UsageReport | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', abort);
      child.kill();
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      resolve(report);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, opts.timeoutMs ?? TIMEOUT_MS);
    opts.signal.addEventListener('abort', abort);
    child.on('error', abort);
    child.on('exit', abort);
    child.stdin.on('error', () => {});

    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    let buffer = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const msg = parse(line);
        if (!msg) continue;
        if (provider === 'codex') {
          if (msg.id === 1) {
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/rateLimits/read' });
          } else if (msg.id === 2) {
            finish(isObj(msg.result) ? readAcpUsage(msg.result, ACCOUNT_BACKEND.codex) : null);
          }
        } else if (typeof msg.origin === 'string' && typeof msg.token === 'string') {
          void fetch(new URL('/api/v1/oauth/usage', msg.origin), {
            headers: { authorization: `Bearer ${msg.token}` },
            signal: AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)]),
          })
            .then(async (r) => finish(r.ok ? readKimiQuota(await r.json()) : null))
            .catch(abort);
        }
      }
    });
    if (provider === 'codex')
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'usage', version: '1' } } });
  });
}

/** `{ data: { kind: 'ok', quota: { usages: { limit5h?, limit7d?, monthTotal? } } } }`, ratios 0–1. */
export function readKimiQuota(body: unknown): UsageReport | null {
  const data = isObj(body) && isObj(body.data) ? body.data : null;
  const quota = data && isObj(data.quota) ? data.quota : null;
  const usages = quota && isObj(quota.usages) ? quota.usages : null;
  if (!usages) return null;
  const windows = (
    [
      ['limit5h', 'session', '5-hour'],
      ['limit7d', 'weekly', '7-day'],
      ['monthTotal', 'monthly', 'monthly'],
    ] as const
  ).flatMap(([key, id, label]) => {
    const entry = usages[key];
    const ratio = isObj(entry) ? num(entry.usedRatio) : undefined;
    if (!isObj(entry) || ratio === undefined) return [];
    const resetsAt = toIso(entry.resetAt);
    return [{ id, label, usedPct: Math.round(ratio * 1000) / 10, ...(resetsAt ? { resetsAt } : {}) }];
  });
  return windows.length ? { source: 'acp-quota', windows } : null;
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** A read younger than this is reused, unless the user asks. */
const REUSE_MS = 60_000;
const POLL_MS = 2 * 60_000;

/**
 * When to read: first on demand (a client asking for usage), then every few minutes, after a turn of
 * that provider, and on the Refresh button. `stop()` kills running reads and starts no more (D14).
 */
export class AccountUsage {
  #abort = new AbortController();
  #running = new Map<AccountProvider, Promise<void>>();
  #readAt = new Map<AccountProvider, number>();
  #poll: NodeJS.Timeout | null = null;

  readonly launch: LaunchFor;
  readonly cwd: string;
  readonly report: (provider: AccountProvider, r: UsageReport, startedAt: number) => void;
  readonly miniMaxSignedIn: () => Promise<boolean>;

  constructor(
    launch: LaunchFor,
    cwd: string,
    report: AccountUsage['report'],
    miniMaxSignedIn: AccountUsage['miniMaxSignedIn'],
  ) {
    this.launch = launch;
    this.cwd = cwd;
    this.report = report;
    this.miniMaxSignedIn = miniMaxSignedIn;
  }

  /** Read every account (and keep doing so). `force` ignores how recent the last read is. */
  async refresh(force = false): Promise<void> {
    if (this.#abort.signal.aborted) return;
    this.#poll ??= setInterval(() => void this.refresh(), POLL_MS).unref();
    await Promise.all(
      (Object.keys(ACCOUNT_BACKEND) as AccountProvider[]).map((provider) => this.read(provider, force)),
    );
  }

  read(provider: AccountProvider, force = false): Promise<void> {
    if (this.#abort.signal.aborted) return Promise.resolve();
    const running = this.#running.get(provider);
    if (running) return running;
    if (!force && Date.now() - (this.#readAt.get(provider) ?? 0) < REUSE_MS) return Promise.resolve();
    const launch = this.launch(provider);
    if (!launch?.installed) {
      if (provider === 'minimax' && this.#readAt.delete(provider))
        this.report(provider, { source: 'cli-command', windows: [] }, Date.now());
      return Promise.resolve();
    }
    const startedAt = Date.now();
    this.#readAt.set(provider, startedAt);
    const read = this.#readReport(provider, launch)
      .then((r) => {
        if (r && !this.#abort.signal.aborted) this.report(provider, r, startedAt);
      })
      .finally(() => this.#running.delete(provider));
    this.#running.set(provider, read);
    return read;
  }

  async #readReport(provider: AccountProvider, launch: ResolvedLaunch): Promise<UsageReport | null> {
    if (provider === 'minimax' && !(await this.miniMaxSignedIn()))
      return { source: 'cli-command', windows: [] };
    return readAccountUsage(provider, launch, { cwd: this.cwd, signal: this.#abort.signal });
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    if (this.#poll) clearInterval(this.#poll);
    await Promise.allSettled(this.#running.values());
  }
}
