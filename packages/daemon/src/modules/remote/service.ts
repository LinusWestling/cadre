import type { RemoteProviderId, RemoteProviderInfo, RemoteStatus } from '@aieditor/shared';
import type { DaemonContext } from '../../core/context.ts';
import { ProviderError, type RemoteProvider } from './provider.ts';

/**
 * Owns the one active remote provider: start/stop, status events, allowed origins, the preview
 * origin, and re-enabling on launch when the setting says so ("on while the app is open", D14).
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
  /** Resolves when the current enable attempt finishes (tests, shutdown). */
  settled: Promise<void> = Promise.resolve();

  constructor(ctx: DaemonContext, providers: Record<RemoteProviderId, RemoteProvider>) {
    this.#ctx = ctx;
    this.#providers = providers;
    ctx.remote.onPreviewPort((port) => void this.#previewChanged(port));
  }

  status(): RemoteStatus {
    return { ...this.#status, connectedDevices: this.#ctx.auth.connectedDeviceIds().size };
  }

  /** The PWA's public origin while on, else null. */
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

  async enable(provider: RemoteProviderId, hostname?: string, accessEmail?: string): Promise<RemoteStatus> {
    const prev = this.#ctx.settings.get().remote ?? { provider: null };
    await this.#ctx.settings.patch({
      remote: {
        provider,
        ...(hostname
          ? { hostname }
          : provider === prev.provider && prev.hostname
            ? { hostname: prev.hostname }
            : {}),
        ...(accessEmail ? { accessEmail } : {}),
      },
    });
    const r = this.#ctx.settings.get().remote;
    this.#begin(provider, r.hostname, r.accessEmail);
    return this.status();
  }

  async disable(): Promise<RemoteStatus> {
    this.#gen += 1;
    const { provider } = this.#ctx.settings.get().remote;
    await this.#ctx.settings.patch({
      remote: { provider: null, ...(provider ? { lastProvider: provider } : {}) },
    });
    await this.#stopActive();
    this.#set({ provider: null, state: 'off' });
    return this.status();
  }

  async stop(): Promise<void> {
    this.#shutdown = true;
    this.#gen += 1;
    await this.#stopActive();
  }

  /** Let device-count changes reach the pill. */
  devicesChanged(): void {
    this.#emit();
  }

  #begin(id: RemoteProviderId, hostname?: string, accessEmail?: string): void {
    if (this.#shutdown) return;
    const gen = ++this.#gen;
    const provider = this.#providers[id];
    this.#set({
      provider: id,
      state: 'starting',
      step: 'detect',
      ...(accessEmail ? { accessEmail } : {}),
      ...(provider.warning ? { warning: provider.warning } : {}),
    });
    this.settled = (async () => {
      await this.#stopActive();
      if (gen !== this.#gen) return;
      if (!this.#appPort) return; // started() will call again once the port is known
      this.#active = provider;
      try {
        const res = await provider.start({
          appPort: this.#appPort,
          previewPort: this.#ctx.remote.previewPort,
          hostname,
          accessEmail,
          onStep: (step, actionUrl) => {
            if (gen !== this.#gen) return;
            this.#set({ ...this.#status, step, ...(actionUrl ? { actionUrl } : { actionUrl: undefined }) });
          },
          onFailure: (error) => {
            if (gen !== this.#gen) return;
            this.#ctx.log.warn('remote provider stopped', { provider: id, error });
            this.#dropOrigin();
            this.#set({ ...this.#status, state: 'error', error, step: undefined, actionUrl: undefined });
          },
        });
        if (gen !== this.#gen) {
          if (this.#active !== provider) await provider.stop();
          return;
        }
        this.#appOrigin = new URL(res.appUrl).origin;
        this.#ctx.auth.policy.allowOrigin(this.#appOrigin);
        this.#ctx.remote.setPreviewOrigin(res.previewUrl);
        this.#set({
          provider: id,
          state: 'on',
          appUrl: res.appUrl,
          ...(res.previewUrl ? { previewUrl: res.previewUrl } : {}),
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
          error,
          ...(e instanceof ProviderError && e.actionUrl ? { actionUrl: e.actionUrl } : {}),
          ...(accessEmail ? { accessEmail } : {}),
        });
      }
    })();
  }

  async #previewChanged(port: number | null): Promise<void> {
    if (!this.#active || this.#status.state !== 'on') return;
    const gen = this.#gen;
    try {
      const url = await this.#active.setPreviewPort(port);
      if (gen !== this.#gen) return;
      this.#ctx.remote.setPreviewOrigin(url);
      const { previewUrl: _old, ...rest } = this.#status;
      this.#set(url ? { ...rest, previewUrl: url } : rest);
    } catch (e) {
      this.#ctx.log.warn('could not expose the preview port', { error: String(e) });
    }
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
    this.#ctx.remote.setPreviewOrigin(null);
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
