import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_APPROVAL_MODE, HUB_LIMITS, type Settings } from '@aieditor/shared';
import { writeJson } from '../../core/jsonFile.ts';
import { applyPatch, normalizeStored } from './validate.ts';

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  checklist: { dismissed: false, reviewed: false, previewed: false },
  theme: 'system',
  whileWorking: 'interrupt',
  defaultMode: DEFAULT_APPROVAL_MODE,
  perProviderMode: {},
  defaultProvider: null,
  defaultModels: {},
  defaultEfforts: {},
  backends: {},
  usageWarnPct: 90,
  idleSleepMin: 30,
  memoryLimitMb: 2048,
  memoryStopMb: 6144,
  autoResumeParents: true,
  providerConcurrency: {},
  hub: {
    maxDepth: HUB_LIMITS.maxDepth,
    maxRunningChildren: HUB_LIMITS.maxRunningChildren,
    maxRunningTotal: HUB_LIMITS.maxRunningTotal,
    maxActive: 20,
    autoArchive: true,
    kimiAgentApproval: false,
  },
  worktreeRoot: 'sibling',
  remote: { provider: null },
};

/** App settings in `<dataDir>/settings.json`. Never touches the CLIs' own config files (D34). */
export class SettingsStore {
  #file: string;
  #value: Settings = structuredClone(DEFAULT_SETTINGS);
  #queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.#file = path.join(dataDir, 'settings.json');
  }

  /** Read the file. A corrupt one is moved to `settings.json.bad-<timestamp>` and defaults are used. */
  async load(): Promise<Settings> {
    let raw: string | null = null;
    try {
      raw = await readFile(this.#file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (raw === null) {
      this.#value = structuredClone(DEFAULT_SETTINGS);
      return this.#value;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new SyntaxError('not an object');
    } catch {
      await this.#backup();
      this.#value = structuredClone(DEFAULT_SETTINGS);
      return this.#value;
    }
    this.#value = normalizeStored(parsed, DEFAULT_SETTINGS);
    return this.#value;
  }

  async #backup(): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    await rename(this.#file, `${this.#file}.bad-${Date.now()}`).catch(() => undefined);
  }

  get(): Settings {
    return this.#value;
  }

  /**
   * Validate and apply a patch (see `applyPatch`), then persist atomically.
   * Throws `bad_request` for unknown keys and invalid values; nothing changes then.
   */
  patch(patch: Record<string, unknown>): Promise<Settings> {
    const run = async (): Promise<Settings> => {
      const next = applyPatch(this.#value, patch);
      await writeJson(this.#file, next);
      this.#value = next;
      return next;
    };
    const result = this.#queue.then(run);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}
