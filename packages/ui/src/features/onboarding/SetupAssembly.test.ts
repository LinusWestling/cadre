import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupAssembly } from './SetupAssembly.tsx';

describe('setup assembly', () => {
  it('reflects each confirmed stage without announcing decorative icons', () => {
    for (const stage of ['example', 'project', 'ready'] as const) {
      const markup = renderToStaticMarkup(createElement(SetupAssembly, { stage }));
      expect(markup).toContain(`setup-assembly-${stage}`);
      expect(markup).toContain('aria-hidden="true"');
    }
  });
});
