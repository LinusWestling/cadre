import { APP_NAME, type ChatItem, type PromptKey, type Settings, STARTER_TOUR } from '@aieditor/shared';

export function promptGuidance(
  text: string,
  prompts: Settings['prompts'],
  first: boolean,
  tracked: boolean | undefined,
  shared: boolean,
  taskAdmin = true,
) {
  const clean = text.trim();
  const command = /^\/task(?:\s|$)/.test(clean) || /\s\/task$/.test(clean);
  if (!command && (clean.startsWith('/') || clean === STARTER_TOUR)) return { prefix: '', canOffer: false };
  const instructions: string[] = [];
  const add = (key: PromptKey) => {
    if (prompts[key].enabled) instructions.push(prompts[key].text);
  };
  if (first && clean !== '/task' && clean !== '/task delete') add('modelFit');
  if (!taskAdmin)
    return {
      canOffer: false,
      canExtend: false,
      replacesOffer: false,
      prefix: instructions.length
        ? `[${APP_NAME} guidance]\n${instructions.join('\n')}\n[User message]\n`
        : '',
    };
  if (command) {
    add('taskCommand');
  } else {
    if (first && prompts.taskOffer.enabled) {
      if (tracked === undefined) instructions.push('Repository tasks are unavailable. Skip the task offer.');
      else {
        instructions.push(
          shared ? 'Other parent sessions are active.' : 'You are the only active parent session.',
          tracked ? 'A repository task is currently tracked.' : 'No repository task is currently tracked.',
        );
        add('taskOffer');
      }
    }
    if (tracked) add('taskProgress');
  }
  return {
    replacesOffer: command && prompts.taskCommand.enabled,
    canExtend:
      tracked === true &&
      clean !== '/task delete' &&
      (command
        ? prompts.taskCommand.enabled
        : prompts.taskProgress.enabled || (first && prompts.taskOffer.enabled)),
    canOffer: first && !command && tracked === false && prompts.taskOffer.enabled,
    prefix: instructions.length ? `[${APP_NAME} guidance]\n${instructions.join('\n')}\n[User message]\n` : '',
  };
}

/** A replacement is still the first message unless another send has already succeeded. */
export function afterDiscard(items: readonly ChatItem[]): true | undefined {
  return items.some((item) => item.kind === 'user' && item.delivery === 'sent') ? undefined : true;
}
