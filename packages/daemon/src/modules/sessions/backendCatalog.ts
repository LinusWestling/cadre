import path from 'node:path';
import {
  type AgentBackendInfo,
  type ApprovalMode,
  BACKEND_PROVIDER,
  type BackendId,
  CLAUDE_MODEL_ALIASES,
  type ModelOption,
  PROVIDERS,
  type ProviderId,
  resolveDefaultMode,
  type Settings,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { readJson, writeJson } from '../../core/jsonFile.ts';
import type { Logger } from '../../core/log.ts';
import type { AgentBackend, EffortInfo } from '../agents/backend.ts';
import { type CreateSessionRequest, defaultBackend } from './registry.ts';

const PROBE_TTL = 30_000;

/**
 * The installed agent backends and what they offer: probe results (cached briefly), model lists
 * (cached in `<dataDir>/agent-models.json`), effort levels (in memory) and the choice of backend,
 * mode and effort for a new session.
 */
export class BackendCatalog {
  #backends = new Map<BackendId, AgentBackend>();
  /** One cached probe per backend: a slow or hung CLI delays only its own provider, never the others. */
  #probes = new Map<BackendId, { at: number; data: Promise<AgentBackendInfo> }>();
  #models = new Map<BackendId, ModelOption[]>();
  #modelProbes = new Map<BackendId, Promise<ModelOption[]>>();
  /** Effort levels learned from ACP agents (probe or live session); Claude native has a static table. */
  #efforts = new Map<BackendId, EffortInfo>();
  #effortProbed = new Set<BackendId>();
  #modelsFile: string;
  /** Writes of the models file, one after another (each writes the latest lists). */
  #saving: Promise<void> = Promise.resolve();
  #log: Logger;

  constructor(dataDir: string, log: Logger) {
    this.#modelsFile = path.join(dataDir, 'agent-models.json');
    this.#log = log;
  }

  /** Model lists remembered from earlier runs. An unreadable cache is a cache miss, not a failed load. */
  async load(): Promise<void> {
    const cached = await readJson<Partial<Record<BackendId, ModelOption[]>> | null>(
      this.#modelsFile,
      null,
    ).catch((err) => {
      this.#log.warn('ignoring unreadable model cache', { file: this.#modelsFile, error: String(err) });
      return null;
    });
    if (!cached || typeof cached !== 'object') return;
    for (const [b, list] of Object.entries(cached))
      if (Array.isArray(list)) this.#models.set(b as BackendId, list);
  }

  register(backend: AgentBackend): void {
    this.#backends.set(backend.id, backend);
    this.#probes.delete(backend.id);
  }

  get(id: BackendId): AgentBackend | undefined {
    return this.#backends.get(id);
  }

  /** What a live session reported about its backend's models and effort levels. */
  learn(id: BackendId, models?: ModelOption[], efforts?: string[]): void {
    if (models?.length) this.#rememberModels(id, models);
    if (efforts?.length && !this.#backends.get(id)?.effortInfo?.()) this.#efforts.set(id, { efforts });
  }

  /** Remember a backend's model list (from a probe or a live session) across restarts. */
  #rememberModels(id: BackendId, list: ModelOption[]): void {
    const prev = this.#models.get(id);
    if (prev && JSON.stringify(prev) === JSON.stringify(list)) return;
    this.#models.set(id, list);
    this.#saving = this.#saving
      .then(() => writeJson(this.#modelsFile, Object.fromEntries(this.#models)))
      .catch((err) => this.#log.warn('saving the model cache failed', { error: String(err) }));
  }

  /** The models a backend offers: cached, else probed once (ACP session/new), Claude native: its aliases. */
  async models(id: BackendId, refresh = false): Promise<ModelOption[]> {
    const backend = this.#backends.get(id);
    if (!backend) return fail('unsupported', `backend ${id} is not available`);
    if (!backend.models) return id === 'claude-native' ? CLAUDE_MODEL_ALIASES : [];
    const probe = backend.models.bind(backend);
    const known = this.#models.get(id);
    // Models are cached on disk, effort levels only in memory: probe once per run to learn them.
    const needEfforts = Boolean(backend.effortInfo) && !this.#efforts.get(id) && !this.#effortProbed.has(id);
    if (known && !refresh && !needEfforts) return known;
    this.#effortProbed.add(id);
    let p = this.#modelProbes.get(id);
    if (!p) {
      p = probe()
        .then((list) => {
          if (list) this.#rememberModels(id, list);
          const eff = backend.effortInfo?.();
          if (eff) this.#efforts.set(id, eff);
          return list ?? [];
        })
        .catch((error: unknown) =>
          fail(
            'agent_failed',
            `Could not discover models for ${id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
        .finally(() => this.#modelProbes.delete(id));
      this.#modelProbes.set(id, p);
    }
    return p;
  }

  #withModels(info: AgentBackendInfo): AgentBackendInfo {
    const backend = this.#backends.get(info.backend);
    const eff = backend?.effortInfo?.() ?? this.#efforts.get(info.backend);
    const effort: Partial<AgentBackendInfo> = eff
      ? {
          efforts: eff.efforts,
          ...(eff.default ? { defaultEffort: eff.default } : {}),
          effortSwitch: Boolean(backend?.effortSwitch),
          ...(eff.unverified ? { effortsUnverified: true } : {}),
        }
      : {};
    const models =
      this.#models.get(info.backend) ??
      (backend && !backend.models && info.backend === 'claude-native' ? CLAUDE_MODEL_ALIASES : undefined);
    return { ...info, ...(models ? { models } : {}), ...effort, modelSwitch: Boolean(backend?.modelSwitch) };
  }

  /** Levels a backend takes, when known (static table or learned from the agent). */
  async effortLevels(id: BackendId): Promise<string[] | undefined> {
    const b = this.#backends.get(id);
    return (b?.effortInfo?.() ?? this.#efforts.get(id))?.efforts;
  }

  async probeAll(force = false): Promise<AgentBackendInfo[]> {
    return (await this.#probeAll(force)).map((i) => this.#withModels(i));
  }

  #probeOne(b: AgentBackend, force = false): Promise<AgentBackendInfo> {
    const hit = this.#probes.get(b.id);
    if (!force && hit && Date.now() - hit.at < PROBE_TTL) return hit.data;
    const data = b.probe().catch(
      (e): AgentBackendInfo => ({
        backend: b.id,
        provider: BACKEND_PROVIDER[b.id],
        installed: false,
        login: { status: 'unknown', method: null },
        modes: [],
        capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
        error: String(e),
      }),
    );
    this.#probes.set(b.id, { at: Date.now(), data });
    return data;
  }

  #probeAll(force = false): Promise<AgentBackendInfo[]> {
    const order = Object.values(PROVIDERS).flatMap((p) => p.backends);
    return Promise.all(
      [...this.#backends.values()]
        .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
        .map((b) => this.#probeOne(b, force)),
    );
  }

  /** One backend's probe; the other backends are not asked. */
  async info(id: BackendId): Promise<AgentBackendInfo | undefined> {
    const b = this.#backends.get(id);
    return b ? this.#withModels(await this.#probeOne(b)) : undefined;
  }

  /** Pick a backend for a provider: the first registered one that is installed and not signed out. */
  async #pickBackend(provider: ProviderId, settings: Settings): Promise<BackendId> {
    // Only this provider's CLIs are asked: starting a Claude session never waits for another provider's CLI.
    const infos = await Promise.all(
      PROVIDERS[provider].backends.flatMap((id) => {
        const b = this.#backends.get(id);
        return b ? [this.#probeOne(b).then((i) => this.#withModels(i))] : [];
      }),
    );
    const mine = infos.filter((i) => settings.backends[i.backend]?.enabled !== false);
    const ok =
      mine.find((i) => i.installed && i.login.status === 'signed-in') ??
      mine.find((i) => i.installed && i.login.status !== 'signed-out') ??
      mine.find((i) => i.installed);
    if (ok) return ok.backend;
    const fallback = PROVIDERS[provider].backends.find(
      (id) => this.#backends.has(id) && settings.backends[id]?.enabled !== false,
    );
    if (fallback) return fallback;
    if (settings.backends[defaultBackend(provider)]?.enabled === false)
      return fail(
        'unsupported',
        `${PROVIDERS[provider].label} has no enabled harness in Settings → Agents & models`,
      );
    return fail('unsupported', `${PROVIDERS[provider].label} is not installed`);
  }

  /** Backend, mode and effort for a new session; refuses a mode or effort the agent does not offer. */
  async select(
    req: CreateSessionRequest,
    settings: Settings,
  ): Promise<{ backendId: BackendId; mode: ApprovalMode; effort: string | undefined }> {
    const backendId = req.backend ?? (await this.#pickBackend(req.provider, settings));
    if (BACKEND_PROVIDER[backendId] !== req.provider)
      fail('bad_request', 'backend does not belong to provider');
    const config = settings.backends[backendId];
    if (config?.enabled === false)
      fail('unsupported', `${backendId} is disabled in Settings → Agents & models`);
    const backend = this.#backends.get(backendId);
    if (!backend) return fail('unsupported', `backend ${backendId} is not available yet`);
    let mode = req.mode ?? resolveDefaultMode(settings, backendId);
    const row = backend.modes.find((m) => m.mode === mode);
    if (row?.native === null) {
      // An inherited default can be more permissive than this CLI supports. Explicit choices still fail.
      const inherited =
        (!req.mode || req.handoffFromId) &&
        backend.modes.some((m) => m.mode === 'accept-edits' && m.native === null);
      if (inherited && backend.modes.some((m) => m.mode === 'ask' && m.native)) mode = 'ask';
      else fail('unsupported', row.note ?? `${backendId} has no ${mode} mode`);
    }
    // An effort the agent never offered is refused up front; the settings default is only a preference.
    const levels = await this.effortLevels(backendId);
    if (req.effort && levels && !levels.includes(req.effort))
      fail('bad_request', `${backendId} takes these effort levels: ${levels.join(', ')}`);
    const preferred = config?.defaultEffort;
    const effort =
      req.effort ?? (preferred && (!levels || levels.includes(preferred)) ? preferred : undefined);
    return { backendId, mode, effort };
  }
}
