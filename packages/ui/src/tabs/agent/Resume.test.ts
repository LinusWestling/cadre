import { isValidElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { ResumeList } from './Resume.tsx';

// Just enough of React to render one instance twice: state by call order.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], i: 0 }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = hooks.i++;
    if (!(i in hooks.slots)) hooks.slots[i] = init;
    return [hooks.slots[i], (v: unknown) => (hooks.slots[i] = v)];
  },
  useRef: (init: unknown) => {
    const i = hooks.i++;
    hooks.slots[i] ??= { current: init };
    return hooks.slots[i];
  },
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useEffect: () => {},
}));
// The daemon asks the CLI for its sessions again before it resumes one: the answer takes a while.
const api = { call: vi.fn(() => new Promise(() => {})) };
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ api, toast: vi.fn() }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));
vi.mock('../../api/hooks.ts', () => ({
  useRpc: () => ({ data: [{ backend: 'codex-acp', externalId: 'x1', title: 'Fix the build' }] }),
}));

type Row = { className?: string; disabled?: boolean; onClick: () => void; children?: ReactNode };

function findRow(node: ReactNode): Row | undefined {
  if (Array.isArray(node)) return node.map(findRow).find(Boolean);
  if (!isValidElement<Row>(node)) return undefined;
  if (node.props.className === 'opt ag-row') return node.props;
  return findRow(node.props.children);
}

it('resumes a past session once, however often its row is clicked', () => {
  const agents = [
    { backend: 'codex-acp', provider: 'codex', installed: true, capabilities: { list: true } },
  ] as never;
  const render = () => {
    hooks.i = 0;
    const row = findRow(ResumeList({ repoId: 'r', agents, onCreated: vi.fn(), onNew: vi.fn() }));
    if (!row) throw new Error('no row');
    return row;
  };

  const first = render();
  expect(first.disabled).toBeFalsy();
  first.onClick();

  expect(render().disabled).toBe(true);
  expect(api.call).toHaveBeenCalledTimes(1);
});
