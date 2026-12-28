import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CommitBar, type CommitProgress } from './CommitBar.tsx';

vi.mock('../../state/desktop.ts', () => ({ hint: (key: string) => key }));

describe('review commit feedback', () => {
  it.each([
    [{ push: false, phase: 'commit' }, 'commit-btn', 'Committing…'],
    [{ push: true, phase: 'commit' }, 'commit-push-btn', 'Committing…'],
    [{ push: true, phase: 'push' }, 'commit-push-btn', 'Pushing…'],
  ] as const)('shows pending work on the selected button', (progress: CommitProgress, button, label) => {
    const html = renderToStaticMarkup(
      createElement(CommitBar, {
        message: 'Finish checkout',
        onMessage: () => {},
        stagedCount: progress.phase === 'commit' ? 3 : 0,
        busy: true,
        progress,
        onCommit: async () => true,
      }),
    );
    const control = html.match(new RegExp(`<button[^>]*data-testid="${button}"[^>]*>.*?</button>`))?.[0];
    expect(control).toContain('aria-busy="true"');
    expect(control).toContain(label);
    expect(html).toContain('Finish checkout</textarea>');
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html).toContain(`role="status">${label}</span>`);
  });
});
