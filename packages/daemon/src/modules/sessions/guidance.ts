import { APP_NAME, type PromptKey, type Settings, STARTER_TOUR } from '@aieditor/shared';

export function promptGuidance(
  text: string,
  prompts: Settings['prompts'],
  first: boolean,
  tracked: boolean,
  shared: boolean,
) {
  const clean = text.trim();
  const command = /^\/task(?:\s|$)/.test(clean) || /\s\/task$/.test(clean);
  if (!command && (clean.startsWith('/') || clean === STARTER_TOUR)) return '';
  const instructions: string[] = [];
  const add = (key: PromptKey) => {
    if (prompts[key].enabled) instructions.push(prompts[key].text);
  };
  if (first && clean !== '/task' && clean !== '/task delete') add('modelFit');
  if (command) {
    if (!prompts.taskCommand.enabled) return '';
    add('taskCommand');
  } else {
    if (first && prompts.taskOffer.enabled) {
      instructions.push(
        shared ? 'Other parent sessions are active.' : 'You are the only active parent session.',
      );
      add('taskOffer');
    }
    if (tracked) add('taskProgress');
  }
  return instructions.length ? `[${APP_NAME} guidance]\n${instructions.join('\n')}\n[User message]\n` : '';
}
