export const PROMPT_COPY = {
  taskOffer:
    "For substantial work only, check get_task. If none exists, briefly offer to track this work at the end of your reply. If you're the only active parent and a task exists, offer to continue, update or remove tracking. With other active parents, suggest merging only related new scope. Mention /task to create or update and /task delete to remove tracking. Don't interrupt work or change scope without consent. Skip quick questions and unrelated work.",
  modelFit:
    'For substantial work, consider whether another installed model would be materially better. Respect explicit choices. Use list_model to compare available options before suggesting a change. Suggest one ready, signed-in, available alternative by exact backend and model with one concrete reason and any supported effort. Avoid exhausted accounts. Never switch or replay automatically. Otherwise stay silent. If recommending a model, skip the optional task offer.',
  taskCommand:
    'The user invoked /task. Call get_task. Use the request or preceding conversation to create or update the repository task via update_task. Merge distinct scope under one clear title, retaining prior criteria and evidence. Ask only if scope is unclear. For exactly /task delete, only call delete_task after get_task. For work you carry out, keep the criteria current with verified evidence as you go. Briefly confirm the result.',
  taskProgress:
    'For related work on the tracked task, use get_task and update_task to record verified progress and concise evidence at meaningful milestones. Preserve other work. Re-read and merge on revision conflict. Mark complete only when every criterion has supporting evidence. Leave unrelated tasks alone.',
};
