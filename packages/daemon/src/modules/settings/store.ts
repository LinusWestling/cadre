import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_APPROVAL_MODE,
  DEFAULT_DESKTOP_THEME,
  DEFAULT_PROMPTS,
  DEFAULT_PUSH_RELAY_URL,
  HUB_LIMITS,
  type ParsedParams,
  PROMPT_KEYS,
  type PromptProposal,
  type SessionSummary,
  type Settings,
} from '@aieditor/shared';
import { fail } from '../../core/errors.ts';
import { writeJson } from '../../core/jsonFile.ts';
import { applyPatch, normalizeStored, promptText } from './validate.ts';

export const DEFAULT_SETTINGS: Settings = {
  prompts: DEFAULT_PROMPTS,
  onboarded: false,
  checklist: { dismissed: false, reviewed: false, previewed: false },
  theme: DEFAULT_DESKTOP_THEME,
  whileWorking: 'interrupt',
  defaultMode: DEFAULT_APPROVAL_MODE,
  perProviderMode: {},
  defaultProvider: null,
  defaultModels: {},
  defaultEfforts: {},
  backends: {},
  usageWarnPct: 90,
  usageWarn: true,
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
  remote: { provider: null, pushRelayUrl: DEFAULT_PUSH_RELAY_URL },
};

/** App settings in `<dataDir>/settings.json`. Never touches the CLIs' own config files (D34). */
export class SettingsStore {
  #file: string;
  #value: Settings = structuredClone(DEFAULT_SETTINGS);
  #queue: Promise<unknown> = Promise.resolve();
  // Pending requests live only for this daemon run, outside all agent-answerable permissions.
  #pending = new Map<string, PromptProposal>();
  onProposalsChanged?: (proposals: PromptProposal[]) => void;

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
    this.#value = normalizeStored(parsed, { ...DEFAULT_SETTINGS, theme: 'system' });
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
  patch(
    patch: Record<string, unknown>,
    expected?: ParsedParams<'settings.set'>['expectedPrompts'],
  ): Promise<Settings> {
    return this.#enqueue(() => {
      for (const key of PROMPT_KEYS) {
        const original = expected?.[key];
        if (!original) continue;
        const current = this.#value.prompts[key];
        if (current.enabled !== original.enabled || current.text !== original.text)
          return fail('conflict', 'This prompt changed. Reopen it to edit the latest version.');
      }
      return this.#write(patch);
    });
  }

  proposals(): PromptProposal[] {
    return [...this.#pending.values()];
  }

  proposePrompt(
    caller: SessionSummary,
    { key, text, reason }: Pick<PromptProposal, 'key' | 'text' | 'reason'>,
  ) {
    return this.#enqueue(() => {
      if (!promptText.safeParse(text).success) return fail('bad_request', 'Invalid prompt text.');
      const current = this.#value.prompts[key];
      if (text === current.text) return fail('conflict', 'This is already the current prompt.');
      const pending = this.proposals().filter((p) => p.key === key);
      if (pending.some((p) => p.text === text)) return fail('conflict', 'This revision is already pending.');
      // Revisions never reuse an id. A click on a previous version cannot approve a replacement.
      const previous = pending.find((p) => p.sessionId === caller.id);
      if (previous) this.#pending.delete(previous.requestId);
      if (this.#pending.size >= 16) return fail('rate_limited', 'Too many prompt changes await review.');
      const requestId = randomUUID();
      this.#pending.set(requestId, {
        requestId,
        sessionId: caller.id,
        title: caller.title,
        provider: caller.provider,
        key,
        reason,
        current,
        text,
      });
      this.onProposalsChanged?.(this.proposals());
      return requestId;
    });
  }

  /** Resolve the exact revision inside the settings write queue, even when two windows answer at once. */
  respondPrompt(requestId: string, decision: 'apply' | 'reject'): Promise<Settings | null> {
    return this.#enqueue(() => {
      const proposal = this.#pending.get(requestId);
      if (!proposal) return fail('conflict', 'This prompt revision is no longer pending.');
      if (decision !== 'apply') {
        this.#pending.delete(requestId);
        this.onProposalsChanged?.(this.proposals());
        return null;
      }
      const { key, current, text } = proposal;
      return this.#write({ prompts: { [key]: { ...current, text } } });
    });
  }

  async #write(patch: Record<string, unknown>): Promise<Settings> {
    const next = applyPatch(this.#value, patch);
    await writeJson(this.#file, next);
    this.#value = next;
    // Invalidate every competing proposal on change, even if a later edit restores the old text.
    const before = this.#pending.size;
    for (const [id, { key, current }] of this.#pending) {
      const saved = next.prompts[key];
      if (saved.text !== current.text || saved.enabled !== current.enabled) this.#pending.delete(id);
    }
    if (before !== this.#pending.size) this.onProposalsChanged?.(this.proposals());
    return next;
  }

  #enqueue<T>(run: () => T | Promise<T>): Promise<T> {
    const result = this.#queue.then(run);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}
