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
  expect(shell).toMatch(
    /\.top \.tabs,\.seg\.navigation,\.settings-body \.seg\{[^}]*grid-auto-columns:minmax\(0,1fr\)/,
  );
  expect(readFileSync(new URL('PlanTab.tsx', import.meta.url), 'utf8')).toContain('size="navigation"');
});

it('uses Plan fields for new and existing Board tasks and gives textareas vertical padding by default', () => {
  const editor = readFileSync(new URL('BoardEditor.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../design/components.css', import.meta.url), 'utf8');
  expect(editor.match(/className="plan-label"/g)).toHaveLength(3);
  expect(editor).toMatch(/<textarea\s+className="plan-input"\s+rows=\{3\}/);
  expect(css).toMatch(/textarea\.in\s*\{[^}]*padding-block:var\(--s2\)/);
});

it('keeps phone tag controls at least 44px tall', () => {
  const css = readFileSync(new URL('../../domains/plan/notes.css', import.meta.url), 'utf8');
  expect(css).toMatch(
    /\.plan-notes\.mobile :is\([^)]*\.plan-select,\.plan-options>button\)\{min-height:44px/,
  );
});
