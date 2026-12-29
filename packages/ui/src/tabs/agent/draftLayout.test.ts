import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('centers a new draft and lets tall drafts scroll from the heading to the last control', () => {
  const css = readFileSync(new URL('./agent.css', import.meta.url), 'utf8').replace(/\s/g, '');
  const body = css.match(/\.ag-draft-body\{([^}]*)\}/)?.[1];
  expect(body).toContain('padding:var(--s6);');
  expect(body).toContain('align-content:safecenter;');
  expect(body).toContain('justify-content:center;');
  expect(body).toContain('overflow-y:auto;');
  expect(css).toContain('.ag-draft-body[hidden]{display:none;}');
});
