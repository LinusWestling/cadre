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

const MENU_MAX = 480;
const MENU_GAP = 6;
const MENU_EDGE = 8;

/** Horizontal placement relative to the chip, within the panel that clips the popover. */
export function menuBounds(chipLeft: number, panelLeft: number, panelRight: number) {
  const width = Math.max(0, Math.min(300, panelRight - panelLeft - 2 * MENU_EDGE));
  const x = Math.max(panelLeft + MENU_EDGE, Math.min(chipLeft, panelRight - MENU_EDGE - width));
  return { left: x - chipLeft, width };
}

/**
 * Where the model menu opens: above the composer when it fits there or there is more room than below the
 * chip, otherwise below the chip. `maxHeight` is the room on that side, so the menu scrolls instead of being
 * cut off by the panel. All values are screen y-coordinates.
 */
export function menuSide(o: {
  chipTop: number;
  chipBottom: number;
  composerTop: number;
  clipTop: number;
  clipBottom: number;
}): { above: boolean; maxHeight: number } {
  const above = Math.min(o.chipTop, o.composerTop) - MENU_GAP - o.clipTop - MENU_EDGE;
  const below = o.clipBottom - o.chipBottom - MENU_GAP - MENU_EDGE;
  const up = above >= MENU_MAX || above >= below;
  return { above: up, maxHeight: Math.max(0, Math.min(MENU_MAX, up ? above : below)) };
}
