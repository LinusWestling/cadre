import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the dev server panel visible from the first frame when opening split Preview', () => {
  const css = readFileSync(new URL('./preview.css', import.meta.url), 'utf8').replace(/\s/g, '');
  expect(css).not.toMatch(/\[data-testid=preview-dev\][^{]*\{[^}]*animation:surface-rise/);
});

it('keeps Show files usable when the shell hides side panels at phone widths', () => {
  const css = readFileSync(new URL('./preview.css', import.meta.url), 'utf8').replace(/\s/g, '');
  const narrow = css.split('@media(max-width:700px){').at(-1);
  expect(narrow).toContain('.pv-workspace:has(>.side){flex-direction:column}');
  expect(narrow).toMatch(/\.pv-workspace>\.side\{[^}]*display:flex/);
});

it('reserves one log viewport as lines arrive, leaving the folded height to its header', () => {
  const css = readFileSync(new URL('./preview.css', import.meta.url), 'utf8').replace(/\s/g, '');
  expect(css).toContain('.pv-dev-logs:has(>.term){height:min(168px,35%)}');
  expect(css).toMatch(/\.pv-dev-logs>\.term\{[^}]*overflow:auto/);
});
