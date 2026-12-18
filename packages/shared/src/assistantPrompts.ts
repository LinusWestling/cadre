import type { ProviderId } from './domain/agents.ts';
import { PROMPT_COPY } from './promptCopy.ts';

export const PROMPT_KEYS = ['taskOffer', 'modelFit', 'taskCommand', 'taskProgress'] as const;
export type PromptKey = (typeof PROMPT_KEYS)[number];
export const PROMPT_TEXT_MAX = 8000;

export interface AssistantPrompt {
  text: string;
  enabled: boolean;
}

export const DEFAULT_PROMPTS: Record<PromptKey, AssistantPrompt> = {
  taskOffer: { text: PROMPT_COPY.taskOffer, enabled: true },
  modelFit: { text: PROMPT_COPY.modelFit, enabled: true },
  taskCommand: { text: PROMPT_COPY.taskCommand, enabled: true },
  taskProgress: { text: PROMPT_COPY.taskProgress, enabled: true },
};

/** A pending, desktop-only revision. Only the settings owner supplies the source and current value. */
export interface PromptProposal {
  requestId: string;
  sessionId: string;
  title: string;
  provider: ProviderId;
  key: PromptKey;
  reason: string;
  current: AssistantPrompt;
  text: string;
}
