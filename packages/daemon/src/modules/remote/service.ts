import type { RemoteProviderId, RemoteProviderInfo, RemoteSetupStep, RemoteStatus } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { ProviderError, type RemoteProvider } from './provider.ts';

/** Waits before remote access that failed or dropped is started again; the last one repeats. */
export const REMOTE_RETRY_MS = [5_000, 15_000, 30_000, 60_000];

/**
 * Owns the one active remote provider: start/stop, status events, allowed origins, and re-enabling
 * on launch when the setting says so ("on while the app is open", D14). While the setting is on it keeps
 * trying: a start that fails (Tailscale not up yet after a reboot) and a provider that stops later are
 * both started again after a growing wait (D63).
 */
export class RemoteService {
  #ctx: DaemonContext;
  #providers: Record<RemoteProviderId, RemoteProvider>;
  #active: RemoteProvider | null = null;
  #status: Omit<RemoteStatus, 'connectedDevices'> = { provider: null, state: 'off' };
  #appPort = 0;
  #appOrigin: string | null = null;
  #gen = 0;
  #shutdown = false;
  #stopping: Promise<void> | null = null;
  #retryMs: number[];
  #retries = 0;
  #retryTimer: NodeJS.Timeout | undefined;
  /** Resolves when the current enable attempt finishes (tests, shutdown). */
  settled: Promise<void> = Promise.resolve();

  constructor(
    ctx: DaemonContext,
    providers: Record<RemoteProviderId, RemoteProvider>,
    retryMs: number[] = REMOTE_RETRY_MS,
  ) {
    this.#ctx = ctx;
    this.#providers = providers;
    this.#retryMs = retryMs;
  }

  status(): RemoteStatus {
    return { ...this.#status, connectedDevices: this.#ctx.auth.connectedDeviceIds().size };
  }

  /** The public origin while remote is on, else null. */
  get appOrigin(): string | null {
    return this.#appOrigin;
  }

  async providers(): Promise<RemoteProviderInfo[]> {
    return Promise.all([this.#providers.tailscale.detect(), this.#providers.cloudflare.detect()]);
  }

  /** Called once the daemon listens. Re-enables the saved provider in the background. */
  async started(appPort: number): Promise<void> {
    this.#appPort = appPort;
    const saved = this.#ctx.settings.get().remote;
    if (saved?.provider) this.#begin(saved.provider, saved.hostname, saved.accessEmail);
  }

  async enable(
    provider: RemoteProviderId,
    hostname?: string,
    accessEmail?: string | null,
  ): Promise<RemoteStatus> {
    const prev = this.#ctx.settings.get().remote ?? { provider: null };
    const next = await this.#ctx.settings.patch({
      remote: {
        provider,
        ...(hostname
          ? { hostname }
          : provider === prev.provider && prev.hostname
            ? { hostname: prev.hostname }
            : {}),
        ...(accessEmail !== undefined ? { accessEmail } : {}),
      },
    });
    this.#ctx.bus.emit('settings.changed', next);
    const r = next.remote;
    this.#begin(provider, r.hostname, r.accessEmail);
    return this.status();
  }

  async disable(): Promise<RemoteStatus> {
    this.#gen += 1;
    clearTimeout(this.#retryTimer);
    const { provider } = this.#ctx.settings.get().remote;
    const next = await this.#ctx.settings.patch({
      remote: { provider: null, ...(provider ? { lastProvider: provider } : {}) },
    });
    this.#ctx.bus.emit('settings.changed', next);
    await this.#stopActive();
    this.#set({ provider: null, state: 'off' });
    return this.status();
  }

  async stop(): Promise<void> {
    this.#shutdown = true;
    this.#gen += 1;
    clearTimeout(this.#retryTimer);
    await this.#stopActive();
  }

  /** Let device-count changes reach the pill. */
  devicesChanged(): void {
    this.#emit();
  }

  /** `retry`: an automatic new attempt. The error stays on screen until it succeeds. */
  #begin(id: RemoteProviderId, hostname?: string, accessEmail?: string, retry = false): void {
    if (this.#shutdown) return;
    const gen = ++this.#gen;
    clearTimeout(this.#retryTimer);
    if (!retry) this.#retries = 0;
    const provider = this.#providers[id];
    const again = () => {
      const wait = this.#retryMs[Math.min(this.#retries, this.#retryMs.length - 1)];
      if (wait === undefined) return;
      this.#retries += 1;
      this.#retryTimer = setTimeout(() => {
        if (gen === this.#gen) this.#begin(id, hostname, accessEmail, true);
      }, wait);
      this.#retryTimer.unref();
    };
    if (!retry)
      this.#set({
        provider: id,
        state: 'starting',
        step: 'detect',
        ...(accessEmail ? { accessEmail } : {}),
        ...(provider.warning ? { warning: provider.warning } : {}),
      });
    let step: RemoteSetupStep | undefined;
    let started = false;
    let failedEarly: string | undefined;
    this.settled = (async () => {
      await this.#stopActive();
      if (gen !== this.#gen) return;
      if (!this.#appPort) return; // started() will call again once the port is known
      this.#active = provider;
      try {
        const res = await provider.start({
          appPort: this.#appPort,
          hostname,
          accessEmail,
          onStep: (current, actionUrl) => {
            // During a retry too: a sign-in or consent page the user must open has to reach the screen.
            if (gen !== this.#gen) return;
            step = current;
            // Keep the failure and its step together while retrying.
            this.#set({ ...this.#status, step: retry ? this.#status.step : step, actionUrl });
          },
          onFailure: (error) => {
            if (gen !== this.#gen) return;
            this.#ctx.log.warn('remote provider stopped', { provider: id, error });
            this.#dropOrigin();
            this.#set({ ...this.#status, state: 'error', error, step, actionUrl: undefined });
            // A provider that fails while its start is still running is settled by that start (below): a second
            // attempt must not overlap the first one's cleanup.
            if (!started) {
              failedEarly = error;
              return;
            }
            this.#retries = 0;
            again();
          },
        });
        if (gen !== this.#gen) {
          if (this.#active !== provider) await provider.stop();
          return;
        }
        started = true;
        if (failedEarly !== undefined) throw new ProviderError(failedEarly);
        this.#appOrigin = new URL(res.appUrl).origin;
        this.#ctx.auth.policy.allowOrigin(this.#appOrigin);
        this.#set({
          provider: id,
          state: 'on',
          appUrl: res.appUrl,
          ...(provider.warning ? { warning: provider.warning } : {}),
          ...(accessEmail ? { accessEmail } : {}),
        });
      } catch (e) {
        if (gen !== this.#gen) return;
        await this.#stopActive().catch(() => {});
        if (gen !== this.#gen) return;
        const error = e instanceof ProviderError ? e.message : 'Could not start remote access';
        if (!(e instanceof ProviderError)) this.#ctx.log.error('remote start failed', { error: String(e) });
        this.#set({
          provider: id,
          state: 'error',
          step,
          error,
          ...(e instanceof ProviderError && e.actionUrl ? { actionUrl: e.actionUrl } : {}),
          ...(accessEmail ? { accessEmail } : {}),
        });
        again();
      }
    })();
  }

  async #stopActive(): Promise<void> {
    const a = this.#active;
    this.#active = null;
    this.#dropOrigin();
    if (a) {
      this.#stopping = a.stop().finally(() => {
        this.#stopping = null;
      });
    }
    await this.#stopping;
  }

  #dropOrigin(): void {
    if (this.#appOrigin) this.#ctx.auth.policy.removeOrigin(this.#appOrigin);
    this.#appOrigin = null;
  }

  #set(s: Omit<RemoteStatus, 'connectedDevices'>): void {
    const clean = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined));
    this.#status = clean as Omit<RemoteStatus, 'connectedDevices'>;
    this.#emit();
  }

  #emit(): void {
    this.#ctx.bus.emit('remote.status', this.status());
  }
}
