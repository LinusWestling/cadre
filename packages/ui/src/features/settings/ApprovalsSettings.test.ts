import type { ApprovalMode, Settings } from '@aieditor/shared';
import { Children, createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ConfirmModal } from '../../design/Modal.tsx';
import { ApprovalsSettings } from './ApprovalsSettings.tsx';

type Choice = { who: string; save: () => Promise<boolean> };
let ask: Choice | null = null;
let confirm: Parameters<typeof ConfirmModal>[0] | undefined;
let busy = false;
let defaultMode: ApprovalMode = 'yolo';
const patch = vi.fn();
const saveBackend = vi.fn();
const changes = new Map<string, (mode: string) => void>();
const clicks = new Map<string, () => void>();

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (initial: unknown) =>
    initial === null
      ? [
          ask,
          (value: Choice | null) => {
            ask = value;
          },
        ]
      : [initial, vi.fn()],
}));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({}) }));
vi.mock('../../api/action.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/action.ts')>()),
  useAction: (fn: unknown) => [fn, busy],
}));
vi.mock('../../domains/agents/data.ts', () => ({ useAgents: () => ({ byBackend: new Map() }) }));
vi.mock('../../domains/settings/KimiAgentApproval.tsx', () => ({ KimiAgentApproval: () => null }));
vi.mock('../../domains/settings/data.ts', () => ({
  useSettings: () => ({
    settings: {
      defaultMode,
      perProviderMode: { claude: 'plan' },
      backends: { 'codex-acp': { defaultMode: 'ask' } },
    } as Settings,
    patch,
    saveBackend,
  }),
}));
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({}) }));
vi.mock('../../design/Modal.tsx', () => ({
  ConfirmModal: (props: Parameters<typeof ConfirmModal>[0]) => {
    confirm = props;
    return null;
  },
}));
vi.mock('../../design/layout.tsx', async (importOriginal) => {
  const kit = await importOriginal<typeof import('../../design/layout.tsx')>();
  return {
    ...kit,
    SettingsRow: (props: Parameters<typeof kit.SettingsRow>[0]) => {
      Children.forEach(props.children, (child) => {
        if (
          !isValidElement<{
            'aria-label': string;
            onChange?: (e: { currentTarget: { value: string } }) => void;
            onClick?: () => void;
          }>(child)
        )
          return;
        const { 'aria-label': label, onChange, onClick } = child.props;
        if (onChange) changes.set(label, (value) => onChange({ currentTarget: { value } }));
        if (onClick) clicks.set(label, onClick);
      });
      return kit.SettingsRow(props);
    },
  };
});
const render = () => renderToStaticMarkup(createElement(ApprovalsSettings));
beforeEach(() => {
  ask = null;
  confirm = undefined;
  busy = false;
  defaultMode = 'yolo';
  patch.mockReset().mockResolvedValue(true);
  saveBackend.mockReset().mockResolvedValue(undefined);
});

it('confirms inheriting Yolo and disables modal dismissal during the save', async () => {
  render();
  changes.get('Default mode for Codex')?.('');
  expect(saveBackend).not.toHaveBeenCalled();
  render();
  expect(confirm?.title).toBe('Make Yolo the default for Codex?');
  busy = true;
  render();
  expect(confirm?.busy).toBe(true);
  confirm?.onConfirm();
  await vi.waitFor(() => expect(ask).toBeNull());
  expect(saveBackend).toHaveBeenCalledWith('codex-acp', { defaultMode: undefined });
});

it('offers one Clear for both Claude backends, and confirms clearing into Yolo', async () => {
  const html = render();
  expect(html.match(/aria-label="Clear Claude Code default"/g)).toHaveLength(1);
  expect(html).toContain('<b>Claude Code default</b><span class="t3 xs">Plan</span>');
  clicks.get('Clear Claude Code default')?.();
  expect(patch).not.toHaveBeenCalled();
  render();
  expect(confirm?.title).toBe('Make Yolo the default for Claude Code?');
  confirm?.onConfirm();
  await vi.waitFor(() => expect(ask).toBeNull());
  expect(patch).toHaveBeenCalledWith({ perProviderMode: { claude: null } });
});
