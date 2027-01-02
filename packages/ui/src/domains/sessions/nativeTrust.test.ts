import { folderTrustChoices, type NativeDialog } from '@aieditor/shared';
import { expect, it } from 'vitest';

const dialog: NativeDialog = {
  title: 'Do you trust the files in this folder?',
  options: [
    { n: 1, label: 'Yes, proceed', selected: true },
    { n: 2, label: 'No, exit', selected: false },
  ],
};

it('preserves the option numbers for either order and highlighted choice', () => {
  expect(folderTrustChoices(dialog)).toEqual({ trust: 1, exit: 2 });
  expect(folderTrustChoices({ ...dialog, title: 'Do you trust this folder?' })).toEqual({
    trust: 1,
    exit: 2,
  });
  expect(
    folderTrustChoices({
      title: 'Quick safety check: Is this a project you created or one you trust? (Like your own code)',
      options: [
        { n: 1, label: 'No, exit', selected: true },
        { n: 2, label: 'Yes, I trust this folder', selected: false },
      ],
    }),
  ).toEqual({ trust: 2, exit: 1 });
});
it('leaves unfamiliar or incomplete dialogs alone', () => {
  for (const title of [null, 'Do you want to proceed?', 'Run “Do you trust this folder?”?'])
    expect(folderTrustChoices({ ...dialog, title })).toBeNull();
  for (const label of ['Yes, proceed and allow all commands', 'Yes, I trust the author', 'No, inspect first'])
    expect(
      folderTrustChoices({
        ...dialog,
        options: dialog.options.map((o) => (o.n === 1 ? { ...o, label } : o)),
      }),
    ).toBeNull();
  expect(
    folderTrustChoices({ ...dialog, options: dialog.options.map((o) => ({ ...o, selected: false })) }),
  ).toBeNull();
  expect(folderTrustChoices({ ...dialog, options: [] })).toBeNull();
});
