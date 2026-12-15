import type { RemoteProviderInfo } from '@aieditor/shared';
import type { ChildHandle, ProcessRunner } from './proc.ts';
import {
  firstUrl,
  ProviderError,
  type RemoteProvider,
  type Started,
  type StartOptions,
  sleep,
} from './provider.ts';

/** research/phone-push-tailscale.md: the macOS CLI lives inside the app bundle. */
const EXTRA_PATHS: Record<string, string[]> = {
  darwin: [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
  ],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
  linux: ['/usr/bin/tailscale', '/usr/local/bin/tailscale'],
};

export const APP_HTTPS_PORT = 443;

export const CT_WARNING =
  'HTTPS certificates publish this machine and tailnet name in public Certificate Transparency logs.';

interface TsStatus {
  BackendState?: string;
  Version?: string;
  Self?: { DNSName?: string; Online?: boolean };
  CertDomains?: string[] | null;
}

class ServeConflict extends ProviderError {}

/**
 * Local ports that foreground Serve sessions on `httpsPort` proxy to, from `tailscale serve status --json`.
 * A session whose port no longer answers was left behind by an app that died (it serves nothing).
 */
export function serveTargets(statusJson: string, httpsPort: number): number[] {
  type Web = Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  let st: { Foreground?: Record<string, { Web?: Web }> };
  try {
    st = JSON.parse(statusJson);
  } catch {
    return [];
  }
  const ports = new Set<number>();
  for (const session of Object.values(st?.Foreground ?? {}))
    for (const [host, web] of Object.entries(session?.Web ?? {})) {
      if (!host.endsWith(`:${httpsPort}`)) continue;
      for (const h of Object.values(web?.Handlers ?? {})) {
        const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(h?.Proxy ?? '');
        if (m) ports.add(Number(m[1]));
      }
    }
  return [...ports];
}

/** Pids of `tailscale serve --https=<httpsPort> http://127.0.0.1:<target>` in `ps -axo pid=,command=` output. */
export function servePids(psOut: string, httpsPort: number, target: number): number[] {
  const tail = ` serve --https=${httpsPort} http://127.0.0.1:${target}`;
  return psOut
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(.*?)\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && /tailscale/i.test(m[2] ?? '') && (m[2] ?? '').endsWith(tail))
    .map((m) => Number(m[1]));
}

/**
 * Foreground `tailscale serve` lives only while the daemon does (D14).
 * Port 443 serves the app.
 */
export class TailscaleProvider implements RemoteProvider {
  readonly id = 'tailscale' as const;
  readonly warning = CT_WARNING;
  #run: ProcessRunner;
  #platform: string;
  #bin: string | null = null;
  #app: ChildHandle | null = null;
  #starting = new Set<ChildHandle>();
  #generation = 0;
  #stopping = false;
  #onFailure: (e: string) => void = () => {};
  readyTimeoutMs = 15_000;
  /** How long a start waits for Tailscale to connect after waking it, and how often it looks. */
  wakeTimeoutMs = 45_000;
  wakePollMs = 1_000;
  #woke = false;

  constructor(run: ProcessRunner, platform: string = process.platform) {
    this.#run = run;
    this.#platform = platform;
  }

  async #binary(): Promise<string | null> {
    this.#bin ??= await this.#run.which('tailscale', EXTRA_PATHS[this.#platform] ?? []);
    return this.#bin;
  }

  async detect(): Promise<RemoteProviderInfo> {
    return (await this.#status()).info;
  }

  /** `state`: Tailscale's own BackendState; null when the CLI got no answer (the app or service is not up). */
  async #status(): Promise<{ info: RemoteProviderInfo; state: string | null }> {
    const command = await this.#binary();
    if (!command)
      return {
        info: { id: 'tailscale', installed: false, ready: false, problem: 'Tailscale is not installed' },
        state: null,
      };
    const r = await this.#run.exec(command, ['status', '--json'], { timeoutMs: 8000 });
    let st: TsStatus = {};
    try {
      st = JSON.parse(r.stdout) as TsStatus;
    } catch {
      return {
        info: {
          id: 'tailscale',
          installed: true,
          command,
          ready: false,
          problem: plain(r.stderr) || 'Tailscale is not running',
        },
        state: null,
      };
    }
    const hostname = st.Self?.DNSName?.replace(/\.$/, '') || undefined;
    const running = st.BackendState === 'Running';
    const httpsReady = !!st.CertDomains?.length;
    let problem: string | undefined;
    if (st.BackendState === 'NeedsLogin') problem = 'Sign in to Tailscale on this computer';
    else if (!running) problem = `Tailscale is ${(st.BackendState ?? 'stopped').toLowerCase()}`;
    else if (!httpsReady) problem = 'Turn on MagicDNS and HTTPS certificates in the Tailscale admin console';
    return {
      info: {
        id: 'tailscale',
        installed: true,
        command,
        ...(st.Version ? { version: st.Version.split('-')[0] } : {}),
        ready: running,
        ...(hostname ? { hostname } : {}),
        httpsReady,
        ...(problem ? { problem } : {}),
      },
      state: st.BackendState ?? null,
    };
  }

  /**
   * Remote access is on but Tailscale is not connected: typical right after the computer restarted, when
   * this app is up before Tailscale is. Open Tailscale (macOS) and connect it, then wait for it. Once per
   * run of the app: a user who disconnects Tailscale later is not fought (D78). Never signs in for them.
   */
  async #wake(command: string, generation: number): Promise<RemoteProviderInfo> {
    let { info, state } = await this.#status();
    let opened = false;
    let connected = false;
    const deadline = performance.now() + this.wakeTimeoutMs;
    while (generation === this.#generation && !info.ready && state !== 'NeedsLogin') {
      if (state === null && !opened && this.#platform === 'darwin') {
        opened = true;
        await this.#run.exec('open', ['-g', '-a', 'Tailscale'], { timeoutMs: 8000 });
      } else if (state === 'Stopped' && !connected) {
        connected = true;
        await this.#run.exec(command, ['up'], { timeoutMs: 20_000 });
      }
      if (performance.now() >= deadline) break;
      await sleep(this.wakePollMs);
      ({ info, state } = await this.#status());
    }
    return info;
  }

  async start(opts: StartOptions): Promise<Started> {
    const generation = this.#generation;
    this.#stopping = false;
    this.#onFailure = opts.onFailure;
    opts.onStep('detect');
    let info = await this.detect();
    if (info.installed && info.command && !this.#woke) {
      // Used up by the first start also when Tailscale was already connected: one that the user
      // disconnects later stays disconnected.
      this.#woke = true;
      if (!info.ready) info = await this.#wake(info.command, generation);
    }
    if (generation !== this.#generation) throw new ProviderError('Tailscale setup was stopped');
    if (!info.installed || !info.command)
      throw new ProviderError('Tailscale is not installed on this computer');
    if (!info.ready) throw new ProviderError(info.problem ?? 'Tailscale is not running');
    if (!info.httpsReady) throw new ProviderError(info.problem ?? 'Enable HTTPS in Tailscale DNS settings');
    if (!info.hostname) throw new ProviderError('Tailscale did not report a DNS name. Check MagicDNS.');
    opts.onStep('serve');
    await this.#serve(info.command, APP_HTTPS_PORT, opts.appPort, opts.onStep, generation);
    return { appUrl: `https://${info.hostname}` };
  }

  async stop(): Promise<void> {
    this.#generation += 1;
    this.#stopping = true;
    const kids = new Set([this.#app, ...this.#starting]);
    this.#app = null;
    await Promise.all(Array.from(kids, (child) => child?.stop()));
  }

  async #serve(
    bin: string,
    httpsPort: number,
    target: number,
    onStep: StartOptions['onStep'],
    generation: number,
  ): Promise<void> {
    // On a fast relaunch, the previous supervisor may still be closing its foreground session.
    // Retry the same foreground request briefly and let Tailscale enforce ownership of the port.
    let deadline = performance.now() + 2500;
    let reclaimed = false;
    while (generation === this.#generation) {
      try {
        const child = await this.#startServe(bin, httpsPort, target, onStep);
        this.#starting.delete(child);
        if (generation === this.#generation) {
          this.#app = child;
          return;
        }
        await child.stop();
        break;
      } catch (e) {
        if (!(e instanceof ServeConflict)) throw e;
        // A session left by a Cadre that died (its target port is dead) never goes away by itself.
        if (!reclaimed) {
          reclaimed = true;
          if (await this.#reclaimStale(bin, httpsPort, target)) deadline = performance.now() + 2500;
        }
        if (performance.now() >= deadline) throw e;
        await sleep(250);
      }
    }
    throw new ProviderError('Tailscale setup was stopped');
  }

  /**
   * Stop foreground Serve sessions on `httpsPort` whose local target no longer answers: left by an
   * app that was killed before it could stop them. Live sessions (another app's, or a running Cadre's)
   * are never touched. Not on Windows (no `ps`). Returns whether one was stopped.
   */
  async #reclaimStale(bin: string, httpsPort: number, target: number): Promise<boolean> {
    if (this.#platform === 'win32') return false;
    const st = await this.#run.exec(bin, ['serve', 'status', '--json'], { timeoutMs: 8000 });
    const stale: number[] = [];
    for (const port of serveTargets(st.stdout, httpsPort))
      if (port !== target && !(await this.#run.listening(port))) stale.push(port);
    if (stale.length === 0) return false;
    const ps = await this.#run.exec('ps', ['-axo', 'pid=,command='], { timeoutMs: 8000 });
    let killed = false;
    for (const port of stale)
      for (const pid of servePids(ps.stdout, httpsPort, port)) killed = this.#run.kill(pid) || killed;
    return killed;
  }

  #startServe(
    bin: string,
    httpsPort: number,
    target: number,
    onStep: StartOptions['onStep'],
  ): Promise<ChildHandle> {
    const child = this.#run.spawn(bin, ['serve', `--https=${httpsPort}`, `http://127.0.0.1:${target}`], {
      stopWithParent: true,
    });
    this.#starting.add(child);
    const tail: string[] = [];
    return new Promise((resolve, reject) => {
      let settled = false;
      let consentUrl: string | undefined;
      const done = (err?: ProviderError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          const stopped = () => {
            this.#starting.delete(child);
            reject(err);
          };
          void child.stop().then(stopped, stopped);
          return;
        }
        resolve(child);
      };
      // Older versions may be quiet when ready, but a consent prompt still requires an admin.
      const timer = setTimeout(() => {
        done(
          consentUrl ? new ProviderError('Allow Serve in Tailscale, then try again.', consentUrl) : undefined,
        );
      }, this.readyTimeoutMs);
      child.onLine((line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
        if (line.toLowerCase().includes(`listener already exists for port ${httpsPort}`)) {
          done(
            new ServeConflict(
              `Tailscale Serve is already using HTTPS port ${httpsPort}. Stop the existing Serve session, then try turning on remote access again.`,
            ),
          );
          return;
        }
        const consent = firstUrl(line, /(^|\.)tailscale\.com$/);
        if (consent) {
          consentUrl = consent;
          onStep('serve', consent);
        }
        if (/available (within|on) your tailnet|proxy http/i.test(line)) done();
        if (/operator|access denied|permission denied/i.test(line))
          done(
            new ProviderError('Tailscale needs permission: run `sudo tailscale set --operator=$USER` once'),
          );
      });
      child.onExit((code) => {
        if (!settled)
          return done(
            new ProviderError(plain(tail.join('\n')) || `tailscale serve exited (${code})`, consentUrl),
          );
        if (!this.#stopping && child === this.#app)
          this.#onFailure(plain(tail.slice(-3).join(' ')) || 'tailscale serve stopped');
      });
    });
  }
}

const plain = (s: string) =>
  s
    .replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' ')
    .slice(0, 300);
