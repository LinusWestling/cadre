import type { ModelOption } from '@aieditor/shared';

export function visibleModels(models: readonly ModelOption[], hidden: ReadonlySet<string>): ModelOption[] {
  return models.filter((model) => !hidden.has(model.id));
}

/** A matching provider name includes all its visible models. Null omits a nonmatching provider. */
export function filterModelGroup(
  providerLabel: string,
  models: readonly ModelOption[],
  hidden: ReadonlySet<string>,
  query: string,
): ModelOption[] | null {
  const visible = visibleModels(models, hidden);
  const search = query.trim().toLowerCase();
  if (providerLabel.toLowerCase().includes(search)) return visible;
  const matches = visible.filter(
    ({ id, label }) => id.toLowerCase().includes(search) || label.toLowerCase().includes(search),
  );
  return matches.length ? matches : null;
}

/**
 * Whether picking a model closes the model menu. With an effort control under the list the menu stays
 * open so effort can be set next; a pick that starts a new chat with another harness still closes it.
 */
export function closesOnPick(hasEffort: boolean, startsNewChat: boolean): boolean {
  return startsNewChat || !hasEffort;
}
