import type { QuestionAnswers } from '@aieditor/shared';
import type {
  AgentBackend,
  BackendSession,
  BackendSink,
  BackendStartOptions,
  PromptImage,
} from '../../src/modules/agents/backend.ts';

export type Reply = (text: string) => Promise<void>;

/** One started CLI: records prompts and closes; each prompt answers with `reply` (default: done). */
export class FakeLive implements BackendSession {
  closes = 0;
  prompts: { text: string; from: string; images?: PromptImage[] }[] = [];
  /** Answers the registry passed on (`respond`). */
  responses: { requestId: string; optionId: string; answers?: QuestionAnswers }[] = [];
  reply: Reply | undefined;
  readonly sink: BackendSink;
  verifiedMode: BackendStartOptions['mode'];
  constructor(sink: BackendSink, mode: BackendStartOptions['mode']) {
    this.verifiedMode = mode;
    this.sink = sink;
  }
  prompt(text: string, from: 'desktop' | 'device', hooks?: { images?: PromptImage[] }): Promise<void> {
    this.prompts.push({ text, from, ...(hooks?.images ? { images: hooks.images } : {}) });
    return this.reply?.(text) ?? Promise.resolve();
  }
  async cancel() {}
  async setMode(mode: BackendStartOptions['mode']) {
    this.verifiedMode = mode;
  }
  async respond(requestId: string, optionId: string, answers?: QuestionAnswers) {
    this.responses.push({ requestId, optionId, ...(answers ? { answers } : {}) });
  }
  async deliverHubMessage(_text: string, _from: string, _signal?: AbortSignal) {}
  async close() {
    this.closes++;
  }
}

/** A codex-acp stand-in whose next start waits until the test releases it (`hold`); `reply`: each CLI's default. */
export function fakeBackend(reply?: Reply) {
  const lives: FakeLive[] = [];
  const starts: BackendStartOptions[] = [];
  let gate: { release: () => void; fail: (e: Error) => void } | undefined;
  const backend: AgentBackend = {
    id: 'codex-acp',
    modes: [],
    probe: async () => ({
      backend: 'codex-acp',
      provider: 'codex',
      installed: true,
      login: { status: 'signed-in', method: null },
      modes: [],
      capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
    }),
    start: async (opts, sink) => {
      starts.push(opts);
      const live = new FakeLive(sink, opts.mode);
      live.reply = reply;
      if (gate) {
        const g = gate;
        gate = undefined;
        await new Promise<void>((resolve, reject) => {
          g.release = resolve;
          g.fail = reject;
        });
      }
      lives.push(live);
      return live;
    },
  };
  return {
    backend,
    lives,
    /** The options of every start, in order. */
    starts,
    /** The next start waits; returns the hand that releases it. */
    hold() {
      const g = { release: () => {}, fail: (_e: Error) => {} };
      gate = g;
      return { release: () => g.release(), fail: (e: Error) => g.fail(e) };
    },
  };
}
