export const PROMPT_COPY = {
  taskOffer:
    'Tasks are the user’s own list for long-running projects. You cannot read or change them. Call offer_task only when the work will clearly run over several sessions or leaves parts the user must follow up themselves. When unsure, do not. Offer at most once in a chat, with a concise title and a few short items in plain words. The app asks the user. Continue working without waiting and do not mention the suggestion in your response.',
  modelFit:
    'For substantial work, consider whether another installed model would be materially better. Respect explicit choices. Use list_model to compare available options before suggesting a change. Suggest one ready, signed-in, available alternative by exact backend and model with one concrete reason and any supported effort. Avoid exhausted accounts. Never switch or replay automatically. Otherwise stay silent. If recommending a model, skip the optional task offer.',
};
