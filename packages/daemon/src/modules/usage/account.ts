import { spawn } from 'node:child_process';
import type { ResolvedLaunch } from '../agents/launch.ts';
import { readAcpUsage } from './acp.ts';
import { readClaudeUsage } from './claude-command.ts';
import { readMiniMaxAccount } from './minimax.ts';
import { isObj, num, toIso, type UsageReport } from './report.ts';

/**
 * Plan limits of the signed-in account, asked from the CLI itself (no model call; the CLI keeps its
 * own token). Codex: `codex app-server`, `account/rateLimits/read`. Kimi: `kimi web --json`, a
 * loopback server with a one-run bearer token, `GET /api/v1/oauth/usage`. MiniMax: `mcode /usage`
 * in a private PTY. Claude: `claude -p /usage`, a local command of the CLI. Each read starts one
 * short-lived process and stops it.
 */
export const ACCOUNT_BACKEND = {
  claude: 'claude-native',
  codex: 'codex-acp',
  kimi: 'kimi-acp',
  minimax: 'minimax-acp',
} as const;
export type AccountProvider = keyof typeof ACCOUNT_BACKEND;

const TIMEOUT_MS = 15_000;
export const ACCOUNT_POLL_MS = 2 * 60_000;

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
    let buffer = '';
    let requested = false;
    const request = new AbortController();
    const finish = (report: UsageReport | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', abort);
      request.abort();
      // Keep this probe in flight until its process exits, including on forced refresh.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
        resolve(report);
        return;
      }
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      child.once('exit', () => {
        clearTimeout(kill);
        resolve(report);
      });
      child.kill();
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, opts.timeoutMs ?? TIMEOUT_MS);
    opts.signal.addEventListener('abort', abort);
    child.on('error', abort);
    // Claude prints one answer and exits: read it once its output is complete.
    if (provider === 'claude') child.on('close', () => finish(readClaudeUsage(buffer)));
    else child.on('exit', abort);
    child.stdin.on('error', () => {});

    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      if (provider === 'claude') return;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const msg = parse(line);
        if (!msg || done) continue;
        if (provider === 'codex') {
          if (msg.id === 1) {
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/rateLimits/read' });
          } else if (msg.id === 2) {
            finish(isObj(msg.result) ? readAcpUsage(msg.result, ACCOUNT_BACKEND.codex) : null);
          }
        } else if (!requested && typeof msg.origin === 'string' && typeof msg.token === 'string') {
          requested = true;
          const url = URL.canParse(msg.origin) ? new URL(msg.origin) : null;
          if (url?.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
            return abort();
          void fetch(new URL('/api/v1/oauth/usage', url), {
            headers: { authorization: `Bearer ${msg.token}` },
            signal: request.signal,
            redirect: 'error',
          })
            .then(async (r) => finish(r.ok ? readKimiQuota(await r.json()) : null))
            .catch(abort);
        }
      }
    });
    if (provider === 'claude') child.stdin.end();
    if (provider === 'codex')
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'usage', version: '1' } } });
  });
}

/** `{ data: { kind: 'ok', quota: { usages: { limit5h?, limit7d?, monthTotal? } } } }`, ratios 0–1. */
export function readKimiQuota(body: unknown): UsageReport | null {
  const data = isObj(body) && isObj(body.data) ? body.data : null;
  const quota = data?.kind === 'ok' && isObj(data.quota) ? data.quota : null;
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

/**
 * When to read: at startup, then every two minutes, after a turn of
 * that provider, and on the Refresh button. Not while a session's own reports are recent (`reported`).
 * `stop()` kills running reads and starts no more (D14).
 */
export class AccountUsage {
  #abort = new AbortController();
  #running = new Map<AccountProvider, Promise<void>>();
  #readAt = new Map<AccountProvider, number>();
  #poll: NodeJS.Timeout | null = null;

  readonly launch: LaunchFor;
  readonly cwd: string;
  readonly report: (provider: AccountProvider, r: UsageReport, startedAt: number) => void;
  /** null: the sign-in check gave no answer. */
  readonly miniMaxSignedIn: () => Promise<boolean | null>;
  /** When a session last reported this provider's windows by itself (Claude's status line). */
  readonly reported: (provider: AccountProvider) => number | undefined;

  constructor(
    launch: LaunchFor,
    cwd: string,
    report: AccountUsage['report'],
    miniMaxSignedIn: AccountUsage['miniMaxSignedIn'],
    reported: AccountUsage['reported'] = () => undefined,
  ) {
    this.launch = launch;
    this.cwd = cwd;
    this.report = report;
    this.miniMaxSignedIn = miniMaxSignedIn;
    this.reported = reported;
  }

  /** Read every account (and keep doing so). `force` ignores how recent the last read is. */
  async refresh(force = false): Promise<void> {
    if (this.#abort.signal.aborted) return;
    this.#poll ??= setInterval(() => void this.refresh(), ACCOUNT_POLL_MS).unref();
    await Promise.all(
      (Object.keys(ACCOUNT_BACKEND) as AccountProvider[]).map((provider) => this.read(provider, force)),
    );
  }

  read(provider: AccountProvider, force = false): Promise<void> {
    if (this.#abort.signal.aborted) return Promise.resolve();
    const running = this.#running.get(provider);
    if (running) return running;
    const last = Math.max(this.#readAt.get(provider) ?? -Infinity, this.reported(provider) ?? -Infinity);
    if (!force && Date.now() - last < REUSE_MS) return Promise.resolve();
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
    if (provider === 'minimax') {
      const signedIn = await this.miniMaxSignedIn();
      // Only a definite sign-out clears the windows; without an answer the last reading stays.
      if (!signedIn) return signedIn === false ? { source: 'cli-command', windows: [] } : null;
    }
    return readAccountUsage(provider, launch, { cwd: this.cwd, signal: this.#abort.signal });
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    if (this.#poll) clearInterval(this.#poll);
    await Promise.allSettled(this.#running.values());
  }
}
