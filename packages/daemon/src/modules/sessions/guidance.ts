import { APP_NAME, type ChatItem, type PromptKey, type Settings, STARTER_TOUR } from '@aieditor/shared';

/** What the agent is told with the first message of a chat. `offers`: it may still suggest a task here. */
export function promptGuidance(text: string, prompts: Settings['prompts'], first: boolean, offers: boolean) {
  const clean = text.trim();
  if (!first || clean.startsWith('/') || clean === STARTER_TOUR) return '';
  const keys: PromptKey[] = offers ? ['modelFit', 'taskOffer'] : ['modelFit'];
  const instructions = keys.flatMap((key) => (prompts[key].enabled ? [prompts[key].text] : []));
  return instructions.length ? `[${APP_NAME} guidance]\n${instructions.join('\n')}\n[User message]\n` : '';
}

/** A replacement is still the first message unless another send has already succeeded. */
export function afterDiscard(items: readonly ChatItem[]): true | undefined {
  return items.some((item) => item.kind === 'user' && item.delivery === 'sent') ? undefined : true;
}
