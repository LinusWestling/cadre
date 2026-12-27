import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { PendingSends } from '../../domains/sessions/components/PendingSends.tsx';
import {
  type FailedDraft,
  type FailedSend,
  failedDraft,
  withoutFailed,
} from '../../domains/sessions/logic.ts';
import { clearDraft, readDraft, readDraftImages, writeDraft, writeDraftImages } from './composerDraft.ts';
import { followDraft, replacedBySend, retryFromDraft } from './draftSends.ts';

const image = { mimeType: 'image/png' as const, data: 'AA' };
const failed = (extra: Partial<FailedSend> = {}): FailedSend =>
  ({ id: 'f1', clientSendId: 'c1', text: 'run the tests', at: '', reason: 'error', ...extra }) as FailedSend;

describe('a failed message and its copy in the composer', () => {
  afterEach(() => clearDraft('chat'));

  it('knows an untouched copy, an edited one and an empty box', () => {
    expect(failedDraft(failed(), 'newer\nrun the tests', [])).toBe('back');
    expect(failedDraft(failed(), 'run the unit tests', [])).toBe('edited');
    expect(failedDraft(failed(), ' ', [])).toBe('empty');
    expect(failedDraft(failed({ images: [image] }), 'run the tests', [])).toBe('edited');
  });

  it('does not take words inside another sentence for the message', () => {
    expect(failedDraft(failed(), 'do not run the tests', [])).toBe('edited');
    expect(withoutFailed('do not run the tests', 'run the tests')).toBe('do not run the tests');
    expect(withoutFailed('run the tests\ndo not run the tests', 'run the tests')).toBe(
      'do not run the tests',
    );
  });

  it('another message typed after the box was cleared leaves the failed one alone', () => {
    const f = failed({ id: 'follow' });
    const at = (text: string) => {
      writeDraft('chat', text);
      return followDraft('chat', f);
    };
    expect(at('run the tests')).toBe('back');
    expect(at('run the unit tests')).toBe('edited');
    expect(replacedBySend([f], ['edited'])).toEqual([f]);
    expect(at('')).toBe('empty');
    expect(at('something else')).toBe('empty');
    expect(replacedBySend([f], ['empty'])).toEqual([]);
    expect(at('run the tests')).toBe('back');
  });

  it('takes only its own text out', () => {
    expect(withoutFailed('newer\nrun the tests', 'run the tests')).toBe('newer');
    expect(withoutFailed('a\nrun the tests\nb', 'run the tests')).toBe('a\nb');
    expect(withoutFailed('run the tests', 'run the tests')).toBe('');
  });

  it('retry empties the box so the message is not sent twice', async () => {
    writeDraft('chat', 'run the tests');
    writeDraftImages('chat', [image]);
    await retryFromDraft('chat', failed({ images: [image] }), async () => true);
    expect(readDraft('chat')).toBe('');
    expect(readDraftImages('chat')).toEqual([]);
  });

  it('a retry that fails too puts text and pictures back', async () => {
    writeDraft('chat', 'run the tests');
    writeDraftImages('chat', [image]);
    await retryFromDraft('chat', failed({ images: [image] }), async () => false);
    expect(readDraft('chat')).toBe('run the tests');
    expect(readDraftImages('chat')).toEqual([image]);
  });

  const row = (draft: FailedDraft, f = failed()) =>
    renderToStaticMarkup(
      createElement(PendingSends, {
        pending: [],
        failed: [f],
        onRetry: () => {},
        onDismiss: () => {},
        draftOf: () => draft,
      }),
    );

  it('exposes an optimistic bubble to the measured desktop handoff', () => {
    const pending = { id: 'pending:c1', clientSendId: 'c1', text: 'run the tests', at: '' };
    const props = { pending: [pending], failed: [], onRetry: () => {}, onDismiss: () => {} };
    const desktop = renderToStaticMarkup(createElement(PendingSends, { ...props, measuredLift: true }));
    expect(desktop).toContain('data-client-send-id="c1"');
    expect(desktop).not.toContain('send-lift');
    const phone = renderToStaticMarkup(createElement(PendingSends, { ...props, phone: true }));
    expect(phone).toContain('send-lift');
  });

  it('says where the text is, and offers Retry only for the message as it was', () => {
    expect(row('back')).toContain('Your text is back in the box.');
    expect(row('back')).toContain('Retry');
    expect(row('edited')).toContain('Your edited text is in the box.');
    expect(row('edited')).not.toContain('Retry');
  });

  it('still warns about a message that may have arrived', () => {
    const html = row('back', failed({ reason: 'timeout' }));
    expect(html).toContain('Delivery unconfirmed');
    expect(html).not.toContain('Retry');
  });
});
