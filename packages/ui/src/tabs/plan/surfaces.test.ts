import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the desktop Plan skin visible through all three views', () => {
  const css = ['plan.css', 'board.css', '../../domains/plan/notes.css']
    .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
    .join('\n');
  // The wallpaper token can contain gradients and URLs, which are invalid in color-mix.
  expect(css).not.toContain('var(--bg)');
  expect(css).not.toMatch(
    /^\.(plan-scroll|plan-notes|note-editor|plan-board|board-lanes)\s*\{[^}]*background:/m,
  );
});

it('gives each workspace and Plan mode an equal column independent of its label or badge', () => {
  const shell = readFileSync(new URL('../../design/app.css', import.meta.url), 'utf8');
  const plan = readFileSync(new URL('plan.css', import.meta.url), 'utf8');
  expect(shell).toContain('grid-template-columns:repeat(4,minmax(0,1fr))');
  expect(plan).toContain('grid-template-columns:repeat(3,minmax(0,1fr))');
});
