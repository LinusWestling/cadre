import { DEFAULT_PROMPTS } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PromptSettings } from './PromptSettings.tsx';

vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({}) }));
vi.mock('../../domains/settings/data.ts', () => ({
  useSettings: () => ({
    settings: {
      prompts: {
        taskOffer: { ...DEFAULT_PROMPTS.taskOffer, enabled: false },
        modelFit: { ...DEFAULT_PROMPTS.modelFit, text: 'A locally edited prompt' },
      },
    },
  }),
}));

it('shows the saved switches beside Edit and marks only changed prompt text as custom', () => {
  const html = renderToStaticMarkup(createElement(PromptSettings));
  expect(html).toMatch(/aria-checked="false" aria-label="Use Task suggestions"/);
  expect(html).toMatch(/role="switch"[^>]+aria-label="Use Model suggestions"/);
  expect(html).toContain('aria-label="Edit Task suggestions"');
  expect(html).toContain('aria-label="Edit Model suggestions"');
  expect(html.match(/>Custom</g)).toHaveLength(1);
  expect(html).not.toContain('A locally edited prompt');
});
