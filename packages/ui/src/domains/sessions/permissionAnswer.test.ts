import type { PermissionRequest } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PermissionButtons } from './components/PermissionButtons.tsx';
import { ANSWER_FAILED, ANSWER_GUARD_MS, createAnswerGuard, type SentAnswer } from './permissionAnswer.ts';

const req = {
  id: 'p1',
  sessionId: 's1',
  kind: 'shell',
  title: 'npm test',
  detail: { command: 'npm test' },
  options: [
    { id: 'yes', kind: 'allow_once', label: 'Allow' },
    { id: 'no', kind: 'reject_once', label: 'Deny' },
  ],
  createdAt: '2026-12-26T10:00:00.000Z',
} as unknown as PermissionRequest;

const buttons = (sent: SentAnswer | null, failed = false) =>
  renderToStaticMarkup(
    createElement(PermissionButtons, {
      req,
      state: { answer: async () => true, sent, failed },
      layout: 'inline',
      onDenyWithNote: () => {},
    }),
  );

describe('answer guard', () => {
  it('never delays the first request', () => {
    expect(createAnswerGuard(() => 0).allows('a')).toBe(true);
  });

  it('ignores a second click that lands on the request taking its place, then lets it be answered', () => {
    let now = 1000;
    const guard = createAnswerGuard(() => now);
    guard.answered('a');
    now += ANSWER_GUARD_MS - 1;
    expect(guard.allows('b')).toBe(false);
    now += 1;
    expect(guard.allows('b')).toBe(true);
  });
});

describe('permission buttons', () => {
  it('keeps the chosen button lit and says what it does', () => {
    const html = buttons({ optionId: 'yes', note: false });
    expect(html).toMatch(/aria-busy="true"[^>]*>Allowing…/);
    expect(html.match(/disabled=""/g)).toHaveLength(3);
    expect(html).toContain('>Deny');
  });

  it('tells Deny and Deny with note apart, which share an option', () => {
    const html = buttons({ optionId: 'no', note: true });
    expect(html.match(/Denying…/g)).toHaveLength(1);
    expect(html).not.toContain('Deny with note…');
  });

  it('says on the request that the answer did not get through, with the buttons back', () => {
    const html = buttons(null, true);
    expect(html).toContain(ANSWER_FAILED);
    expect(html).not.toContain('disabled=""');
  });
});
