import { expect, it } from 'vitest';
import { isTrustDialog, trustOption } from './nativeTrust.ts';

it('names only known Claude trust choices without changing their meaning', () => {
  expect(trustOption('Yes, I trust this folder')).toBe('Trust this folder');
  expect(trustOption('Yes, proceed')).toBe('Trust this folder');
  expect(trustOption('No, exit')).toBe('Cancel task');
  expect(trustOption('No, inspect first')).toBe('No, inspect first');
});

it('recognises both trust-dialog titles and leaves unknown titles generic', () => {
  expect(isTrustDialog('Do you trust the files in this folder?')).toBe(true);
  expect(
    isTrustDialog('Quick safety check: Is this a project you created or one you trust? (Like your own code)'),
  ).toBe(true);
  expect(isTrustDialog('Do you want to proceed?')).toBe(false);
  expect(isTrustDialog(undefined)).toBe(false);
});
