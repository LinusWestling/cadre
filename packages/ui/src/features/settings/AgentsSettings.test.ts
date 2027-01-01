import { createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AgentsSettings } from './AgentsSettings.tsx';

const saveBackend = vi.fn();
const check = vi.fn();
const toast = vi.fn();
let blur: ((event: { currentTarget: { value: string } }) => Promise<void>) | undefined;

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ toast }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast }) }));
vi.mock('../../api/savedSwitch.ts', () => ({ useSavedSwitch: () => ({ on: true }) }));
vi.mock('../../domains/settings/data.ts', () => ({
  useSettings: () => ({
    settings: { backends: { 'codex-acp': { command: 'saved', defaultModel: 'base' } } },
    saveBackend,
  }),
}));
vi.mock('../../domains/agents/AgentConnect.tsx', () => ({ useConnect: () => ({ check }) }));
vi.mock('../../domains/agents/data.ts', () => ({
  useAgents: () => ({ byBackend: new Map([['codex-acp', { installed: true }]]) }),
  useModelDiscovery: () => ({
    models: [
      { id: 'base', label: 'Base model' },
      { id: 'other', label: 'Other model' },
    ],
  }),
}));
vi.mock('../../domains/agents/modelPrefs.ts', () => ({ useHiddenModels: () => ({ hidden: new Set() }) }));
vi.mock('../../domains/agents/knowledge/HarnessCapabilities.tsx', () => ({
  HarnessCapabilities: () => null,
}));
vi.mock('./Connection.tsx', () => ({
  Connection: ({ provider, options }: { provider: string; options: (backend: string) => ReactElement }) =>
    provider === 'codex' ? options('codex-acp') : null,
}));
vi.mock('../../design/layout.tsx', async (importOriginal) => {
  const kit = await importOriginal<typeof import('../../design/layout.tsx')>();
  return {
    ...kit,
    Disclosure: ({ children }: Parameters<typeof kit.Disclosure>[0]) => children,
    SettingsRow: (props: Parameters<typeof kit.SettingsRow>[0]) => {
      if (
        props.label === 'Launch command' &&
        isValidElement<{ onBlur: NonNullable<typeof blur> }>(props.children)
      )
        blur = props.children.props.onBlur;
      return kit.SettingsRow(props);
    },
  };
});

it('restores a rejected launch command without rechecking the CLI', async () => {
  renderToStaticMarkup(createElement(AgentsSettings));
  expect(blur).toBeTypeOf('function');
  const currentTarget = { value: 'edited' };
  saveBackend.mockRejectedValueOnce(new Error('Invalid command'));
  await blur?.({ currentTarget });
  expect(saveBackend).toHaveBeenCalledWith('codex-acp', { command: 'edited' });
  expect(toast).toHaveBeenCalledWith('Invalid command', 'error');
  expect(currentTarget.value).toBe('saved');
  expect(check).not.toHaveBeenCalled();
});

it('keeps the configured default model checked and prevents hiding it', () => {
  const html = renderToStaticMarkup(createElement(AgentsSettings));
  expect(html).toMatch(/aria-checked="true" aria-label="Base model"[^>]+disabled=""/);
  expect(html).not.toMatch(/aria-label="Other model"[^>]+disabled=""/);
});
