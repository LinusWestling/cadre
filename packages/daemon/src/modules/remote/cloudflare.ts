import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { APP_NAME, type RemoteProviderInfo } from '@aieditor/shared';
import type { ChildHandle, ProcessRunner } from './proc.ts';
import {
  firstUrl,
  ProviderError,
  type RemoteProvider,
  type Started,
  type StartOptions,
  sleep,
} from './provider.ts';

const EXTRA_PATHS: Record<string, string[]> = {
  darwin: ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'],
  win32: [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ],
  linux: ['/usr/bin/cloudflared', '/usr/local/bin/cloudflared'],
};

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export type ProbeFetch = (url: string) => Promise<{ status: number; location: string | null }>;

const realProbe: ProbeFetch = async (url) => {
  const r = await fetch(url, {
    redirect: 'manual',
    headers: { 'x-requested-with': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(10_000),
  });
  return { status: r.status, location: r.headers.get('location') };
};

/** What a request without Cloudflare Access sign-in got back. */
export function judgeProbe(r: { status: number; location: string | null }): 'refused' | 'open' | 'retry' {
  if (r.status === 418) return 'open'; // reached our probe ingress: no Access policy in front
  if ([301, 302, 303, 307, 308].includes(r.status)) {
    try {
      if (r.location && /\.cloudflareaccess\.com$/i.test(new URL(r.location, 'https://x').hostname))
        return 'refused';
    } catch {}
    return 'retry';
  }
  if (r.status === 401 || r.status === 403) return 'refused';
  return 'retry'; // 404/502/530 while DNS and the tunnel come up
}

export interface CloudflareOptions {
  /** The installed app's name: the tunnel is named after it. */
  name?: string;
  dataDir: string;
  home?: string;
  platform?: string;
  probe?: ProbeFetch;
  /** Access test: how long to wait for DNS + tunnel before giving up. */
  probeTimeoutMs?: number;
  probeIntervalMs?: number;
  loginTimeoutMs?: number;
}

/**
 * Cloudflare Tunnel + Access with the user's own domain (D1, D2, D17). The app runs a NAMED
 * tunnel in the foreground as its child (D14). Ingress lives in our own config file in the data
 * dir, passed with `--config`; the user's `~/.cloudflared/config.yml` is never written.
 *
 * Order (ob-remote-cf): login → named tunnel → DNS routes → **Access test with the tunnel
 * pointing at a 418 stub** → only then the real ingress. The tunnel stays closed to the app
 * until a request without sign-in is refused.
 */
export class CloudflareProvider implements RemoteProvider {
  readonly id = 'cloudflare' as const;
  readonly warning = 'Internet-facing. Protected by your Cloudflare Access policy and device pairing.';
  #run: ProcessRunner;
  #o: Required<Omit<CloudflareOptions, 'home' | 'platform'>> & { home: string; platform: string };
  #bin: string | null = null;
  #child: ChildHandle | null = null;
  #stopping = false;
  #tunnel: { id: string; credentials: string } | null = null;
  #onFailure: (e: string) => void = () => {};

  constructor(run: ProcessRunner, opts: CloudflareOptions) {
    this.#run = run;
    this.#o = {
      dataDir: opts.dataDir,
      name: opts.name ?? APP_NAME,
      home: opts.home ?? os.homedir(),
      platform: opts.platform ?? process.platform,
      probe: opts.probe ?? realProbe,
      probeTimeoutMs: opts.probeTimeoutMs ?? 120_000,
      probeIntervalMs: opts.probeIntervalMs ?? 3000,
      loginTimeoutMs: opts.loginTimeoutMs ?? 10 * 60_000,
    };
  }

  get #cfDir() {
    return path.join(this.#o.home, '.cloudflared');
  }

  get configFile(): string {
    return path.join(this.#o.dataDir, 'cloudflared.yml');
  }

  async #binary(): Promise<string | null> {
    this.#bin ??= await this.#run.which('cloudflared', EXTRA_PATHS[this.#o.platform] ?? []);
    return this.#bin;
  }

  async #certExists(): Promise<boolean> {
    const fromEnv = process.env.TUNNEL_ORIGIN_CERT;
    return (
      (fromEnv && (await this.#run.fileExists(fromEnv))) ||
      this.#run.fileExists(path.join(this.#cfDir, 'cert.pem'))
    );
  }

  async detect(): Promise<RemoteProviderInfo> {
    const command = await this.#binary();
    if (!command)
      return { id: 'cloudflare', installed: false, ready: false, problem: 'cloudflared is not installed' };
    const v = await this.#run.exec(command, ['--version'], { timeoutMs: 8000 });
    const version = /version\s+([\w.-]+)/i.exec(v.stdout + v.stderr)?.[1];
    const ready = await this.#certExists();
    return {
      id: 'cloudflare',
      installed: true,
      command,
      ...(version ? { version } : {}),
      ready,
      ...(ready ? {} : { problem: 'Not signed in to Cloudflare yet' }),
    };
  }

  async start(opts: StartOptions): Promise<Started> {
    this.#stopping = false;
    this.#onFailure = opts.onFailure;
    const hostname = opts.hostname?.toLowerCase().trim();
    if (!hostname || !HOSTNAME.test(hostname))
      throw new ProviderError('Enter a hostname on your Cloudflare domain, e.g. code.example.com');
    opts.onStep('detect');
    const bin = await this.#binary();
    if (!bin) throw new ProviderError('cloudflared is not installed on this computer');

    if (!(await this.#certExists())) {
      opts.onStep('login');
      await this.#login(bin, opts.onStep);
    }

    opts.onStep('tunnel');
    // The beta beside the official app needs a tunnel of its own.
    const name = `${this.#o.name}-${os.hostname().split('.')[0]}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const id = await this.#ensureTunnel(bin, name);
    this.#tunnel = { id, credentials: path.join(this.#cfDir, `${id}.json`) };

    opts.onStep('dns');
    const r = await this.#run.exec(bin, ['tunnel', 'route', 'dns', id, hostname], { timeoutMs: 30_000 });
    if (r.code !== 0 && !/already (exists|configured)/i.test(r.stderr + r.stdout))
      throw new ProviderError(`Could not add DNS for ${hostname}: ${oneLine(r.stderr || r.stdout)}`);

    // Access test: the tunnel serves only a 418 stub, so nothing of the app is reachable yet.
    opts.onStep('access-test');
    await this.#writeConfig(hostname, null);
    await this.#launch(bin);
    try {
      await this.#accessTest(hostname, opts.accessEmail);
    } catch (e) {
      await this.stop();
      throw e;
    }

    opts.onStep('serve');
    await this.#relaunch(bin, hostname, opts.appPort);
    return { appUrl: `https://${hostname}` };
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    const c = this.#child;
    this.#child = null;
    await c?.stop();
  }

  async #relaunch(bin: string, host: string, appPort: number): Promise<void> {
    await this.#writeConfig(host, appPort);
    const old = this.#child;
    this.#child = null;
    await old?.stop();
    this.#stopping = false;
    await this.#launch(bin);
  }

  async #login(bin: string, onStep: StartOptions['onStep']): Promise<void> {
    const child = this.#run.spawn(bin, ['tunnel', 'login']);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        void child.stop();
        reject(new ProviderError('Cloudflare sign-in timed out'));
      }, this.#o.loginTimeoutMs);
      child.onLine((l) => {
        const url = firstUrl(l, /(^|\.)cloudflare\.com$/);
        if (url) onStep('login', url);
      });
      child.onExit((code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new ProviderError('Cloudflare sign-in did not finish'));
      });
    });
  }

  async #ensureTunnel(bin: string, name: string): Promise<string> {
    const list = await this.#run.exec(bin, ['tunnel', 'list', '--output', 'json', '--name', name], {
      timeoutMs: 30_000,
    });
    try {
      const found = (
        JSON.parse(list.stdout) as Array<{ id: string; name: string; deleted_at?: string }>
      ).find((t) => t.name === name && (!t.deleted_at || t.deleted_at.startsWith('0001')));
      if (found?.id) return found.id;
    } catch {}
    const made = await this.#run.exec(bin, ['tunnel', 'create', '--output', 'json', name], {
      timeoutMs: 30_000,
    });
    const id = UUID.exec(made.stdout)?.[0] ?? UUID.exec(made.stderr)?.[0];
    if (made.code !== 0 || !id)
      throw new ProviderError(`Could not create the tunnel: ${oneLine(made.stderr || made.stdout)}`);
    return id;
  }

  async #writeConfig(host: string, appPort: number | null) {
    const t = this.#tunnel as { id: string; credentials: string };
    const svc = (p: number | null) => (p ? `http://127.0.0.1:${p}` : 'http_status:418');
    const yml = [
      '# Written by the app. Passed with --config; ~/.cloudflared/config.yml is never touched.',
      `tunnel: ${t.id}`,
      `credentials-file: ${JSON.stringify(t.credentials)}`,
      'no-autoupdate: true',
      'ingress:',
      `  - hostname: ${host}`,
      `    service: ${svc(appPort)}`,
      '  - service: http_status:404',
      '',
    ].join('\n');
    await writeFile(this.configFile, yml, { mode: 0o600 });
  }

  #launch(bin: string): Promise<void> {
    const t = this.#tunnel as { id: string };
    const child = this.#run.spawn(bin, [
      'tunnel',
      '--no-autoupdate',
      '--config',
      this.configFile,
      'run',
      t.id,
    ]);
    this.#child = child;
    const tail: string[] = [];
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        resolve(); // still alive: connections usually register within seconds
      }, 20_000);
      child.onLine((l) => {
        tail.push(l);
        if (tail.length > 20) tail.shift();
        if (!settled && /registered tunnel connection/i.test(l)) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });
      child.onExit((code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new ProviderError(`cloudflared exited (${code}): ${oneLine(tail.join(' '))}`));
        } else if (!this.#stopping && child === this.#child)
          this.#onFailure(oneLine(tail.join(' ')) || 'cloudflared stopped');
      });
    });
  }

  async #accessTest(host: string, email?: string): Promise<void> {
    const deadline = Date.now() + this.#o.probeTimeoutMs;
    for (;;) {
      let verdict: 'refused' | 'open' | 'retry' = 'retry';
      try {
        verdict = judgeProbe(await this.#o.probe(`https://${host}/api/health`));
      } catch {}
      if (verdict === 'refused') return;
      if (verdict === 'open')
        throw new ProviderError(
          `A request without sign-in reached ${host}. In Cloudflare Zero Trust, add an Access application for ${host} that allows only ${email ?? 'your email'}, then try again.`,
        );
      if (Date.now() > deadline)
        throw new ProviderError(`${host} did not answer in time. Check the DNS record and try again.`);
      await sleep(this.#o.probeIntervalMs);
    }
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);
