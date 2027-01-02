import { APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { updateChip } from './updateChip.ts';

describe('updateChip', () => {
  it('is hidden only when there is nothing to report', () => {
    expect(updateChip({ state: 'none' })).toBeNull();
    expect(updateChip({ state: 'checking' })).toBeNull();
    expect(updateChip({ state: 'off', reason: 'development build' })).toBeNull();
    expect(updateChip({ state: 'error', error: 'offline' })).toMatchObject({
      label: 'Update issue',
      tone: 'bad',
    });
  });

  it('shows an available update while it downloads', () => {
    expect(updateChip({ state: 'available', version: '1.2.3' })).toMatchObject({
      label: 'Downloading update…',
      busy: false,
      title: `${APP_NAME} 1.2.3 is downloading`,
    });
  });

  it('says that the restart waits for idle, and stays clickable to cancel it', () => {
    expect(updateChip({ state: 'downloaded', version: '1.2.3' }, true)).toMatchObject({
      label: 'Restarts when idle',
      busy: false,
    });
    expect(updateChip({ state: 'downloaded', installing: true }, true)?.label).toBe('Updating…');
  });

  it('offers a one-click update when the download is ready', () => {
    expect(updateChip({ state: 'downloaded', version: '1.2.3' })).toMatchObject({
      label: 'Update',
      busy: false,
    });
  });

  it('is busy while installing and offers a retry after a failure', () => {
    expect(updateChip({ state: 'downloaded', installing: true })).toMatchObject({
      label: 'Updating…',
      busy: true,
    });
    expect(updateChip({ state: 'downloaded', installError: 'bad signature' })).toMatchObject({
      label: 'Retry update',
      tone: 'bad',
      title: 'bad signature',
    });
  });
});

it('offers a Store update without claiming it has downloaded', () => {
  expect(updateChip({ state: 'store' })).toMatchObject({
    label: 'Update',
    title: 'Update with Microsoft Store',
    busy: false,
  });
  expect(updateChip({ state: 'store', installing: true })).toMatchObject({ label: 'Updating…', busy: true });
});
