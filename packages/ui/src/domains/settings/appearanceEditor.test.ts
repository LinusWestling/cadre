import { expect, it, vi } from 'vitest';
import { type Appearance, appearanceWriter, defaults, mergeAppearance } from '../../state/appearance.ts';
import { cleanDraft, type Draft, draftChanges, editDraft, saveDraft } from './appearanceEditor.ts';

function editor() {
  let committed = defaults;
  let draft: Draft = cleanDraft;
  let mounted = true;
  const persist = vi.fn(async (value: Appearance) => value);
  const commit = appearanceWriter(
    defaults,
    (next) => {
      committed = next;
    },
    (value, patch) => persist(mergeAppearance(value, patch)),
  );
  function dispatch(action: Parameters<typeof editDraft>[1]) {
    if (mounted) draft = editDraft(draft, action);
  }
  return {
    dispatch,
    persist,
    apply: () => saveDraft(draft.patch, commit, dispatch),
    value: () => mergeAppearance(committed, draftChanges(draft)),
    result: () => draft.result,
    committed: () => committed,
    close: () => {
      mounted = false;
    },
  };
}

it('keeps new edits made while saving and reverts only those edits to the confirmed values', async () => {
  const ui = editor();
  ui.dispatch({ edit: { skin: 'neon', levels: { neon: 72 } } });
  const saving = ui.apply();
  ui.dispatch({ edit: { hue: 284, levels: { neon: 12 } } });
  expect(ui.value()).toMatchObject({ skin: 'neon', hue: 284, levels: { neon: 12 } });
  await saving;
  expect(ui.value()).toMatchObject({ skin: 'neon', hue: 284, levels: { neon: 12 } });
  expect(ui.committed()).toMatchObject({ skin: 'neon', hue: defaults.hue, levels: { neon: 72 } });
  ui.dispatch('revert');
  expect(ui.value()).toEqual(ui.committed());
  expect(ui.result()).toBeUndefined();
});

it('retries the failed submission together with later changes', async () => {
  const ui = editor();
  ui.persist.mockRejectedValueOnce(new Error('disk full'));
  ui.dispatch({ edit: { hue: 284, levels: { frost: 10 } } });
  const saving = ui.apply();
  ui.dispatch({ edit: { skin: 'clay', levels: { clay: 88 } } });
  await expect(saving).rejects.toThrow('Could not save');
  expect(ui.result()).toBe('failed');
  expect(ui.committed()).toEqual(defaults);
  const wanted = ui.value();
  expect(wanted).toMatchObject({ hue: 284, skin: 'clay', levels: { frost: 10, clay: 88 } });
  await ui.apply();
  expect(ui.result()).toBe('saved');
  expect(ui.committed()).toEqual(wanted);
});

it('publishes the save even when Quick closes before it completes', async () => {
  const ui = editor();
  ui.dispatch({ edit: { hue: 284 } });
  const saving = ui.apply();
  ui.close();
  expect(ui.committed()).toEqual(defaults);
  await saving;
  expect(ui.committed().hue).toBe(284);
  expect(ui.result()).toBeUndefined();
});
