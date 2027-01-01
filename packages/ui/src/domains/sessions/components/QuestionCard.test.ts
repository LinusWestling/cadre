import type { PermissionRequest } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { QuestionCard } from './QuestionCard.tsx';

vi.mock('../../../state/app.tsx', () => ({ useApp: () => ({}) }));
const questions = [
  {
    header: 'Format',
    question: 'Which format?',
    multiSelect: false,
    options: [{ label: 'Markdown (Recommended)' }, { label: 'JSON' }],
  },
  { header: 'Content', question: 'Which messages?', multiSelect: true, options: [{ label: 'Replies' }] },
];
function sheet(count: number) {
  const req = {
    id: 'ask',
    questions: questions.slice(0, count),
    options: [{ id: 'skip', kind: 'reject_once', label: 'Skip' }],
  } as PermissionRequest;
  return renderToStaticMarkup(createElement(QuestionCard, { req }));
}
it('shows only the active prompt, with a direct custom answer and an explicit next step', () => {
  const html = sheet(2);
  expect(html).toContain('Question 1 of 2');
  expect(html).toContain('Which format?');
  expect(html).toContain('Content');
  expect(html).not.toContain('Which messages?');
  expect(html).toContain('<input');
  expect(html).toContain('Next');
  expect(html).toContain('Skip all');
});
it('offers a direct send for a single question', () => {
  const html = sheet(1);
  expect(html).toContain('Send answer');
  expect(html).not.toContain('Next');
  expect(html).not.toContain('Skip all');
});
