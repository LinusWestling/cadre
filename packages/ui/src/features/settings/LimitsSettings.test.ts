import type { Settings } from '@aieditor/shared';
import { Children, createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { LimitsSettings } from './LimitsSettings.tsx';

const patch = vi.fn();
const { picker, bridge } = vi.hoisted(() => {
  const picker = vi.fn();
  return { picker, bridge: { pickFolder: picker as typeof picker | undefined } };
});
const actions = new Map<string, () => void>();
let worktreeRoot = 'sibling';
let error: Error | undefined;
let loaded = true;
const reload = vi.fn();

vi.mock('../../state/desktop.ts', () => ({ desktop: bridge }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({}) }));
vi.mock('../../domains/settings/data.ts', () => ({
  useSettings: () => ({
    settings:
      loaded &&
      ({
        worktreeRoot,
        hub: { autoArchive: true },
        providerConcurrency: {},
        idleSleepMin: 0,
        memoryLimitMb: 0,
        memoryStopMb: 0,
      } as Settings),
    error,
    patch,
    reload,
  }),
}));
vi.mock('../../design/layout.tsx', async (importOriginal) => {
  const kit = await importOriginal<typeof import('../../design/layout.tsx')>();
  return {
    ...kit,
    Disclosure: ({ children }: Parameters<typeof kit.Disclosure>[0]) => children,
    SettingsRow: (props: Parameters<typeof kit.SettingsRow>[0]) => {
      Children.forEach(props.children, (child) => {
        if (
          isValidElement<{
            'aria-label'?: string;
            label?: string;
            onChange?: (on: boolean) => void;
            onClick?: () => void;
          }>(child)
        ) {
          const label = child.props['aria-label'] ?? child.props.label;
          if (label)
            actions.set(label, () =>
              child.props.onClick ? child.props.onClick() : child.props.onChange?.(false),
            );
        }
      });
      return kit.SettingsRow(props);
    },
  };
});

const render = () => renderToStaticMarkup(createElement(LimitsSettings));
beforeEach(() => {
  actions.clear();
  patch.mockReset();
  picker.mockReset();
  bridge.pickFolder = picker;
  error = undefined;
  loaded = true;
  worktreeRoot = 'sibling';
});

it('patches just the auto-archive preference and retains the saved choice on failure', async () => {
  patch.mockResolvedValue(false);
  expect(render()).toMatch(/aria-checked="true" aria-label="Archive finished sub-agents"/);
  actions.get('Archive finished sub-agents')?.();
  expect(patch).toHaveBeenCalledWith({ hub: { autoArchive: false } });
  expect(render()).toMatch(/aria-checked="true" aria-label="Archive finished sub-agents"/);
});

it('shows, chooses and resets a worktree folder, and ignores a cancelled picker', async () => {
  expect(render()).toContain('Beside each repository');
  expect(render()).not.toContain('Reset worktree folder');
  picker.mockResolvedValueOnce(null).mockResolvedValueOnce('/path/to/new/worktrees');
  await actions.get('Choose worktree folder')?.();
  expect(patch).not.toHaveBeenCalled();
  await actions.get('Choose worktree folder')?.();
  expect(picker).toHaveBeenCalledWith('worktrees');
  expect(patch).toHaveBeenCalledWith({ worktreeRoot: '/path/to/new/worktrees' });
  worktreeRoot = '/path/to/new/worktrees';
  bridge.pickFolder = undefined;
  const html = render();
  expect(html).toContain('title="/path/to/new/worktrees"');
  expect(html).not.toContain('Choose worktree folder');
  expect(html).toContain('Reset worktree folder');
  actions.get('Reset worktree folder')?.();
  expect(patch).toHaveBeenLastCalledWith({ worktreeRoot: 'sibling' });
});

it('describes warnings and pressure restarts without implying that they always run', () => {
  const html = render();
  expect(html).toContain('May warn working agents at twice the limit.');
  expect(html).toContain('unless all three limits are off.');
});

it('shows the shared retry on a failed settings read', () => {
  error = new Error('Read failed');
  // A failed refresh keeps the settings that are already here.
  expect(render()).toContain('Process memory');
  loaded = false;
  const html = render();
  expect(html).toContain('Couldn’t load settings');
  expect(html).toContain('Read failed');
  expect(html).toContain('Retry');
});
