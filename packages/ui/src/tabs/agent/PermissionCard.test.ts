import type { PermissionRequest } from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { PermissionCard } from './PermissionCard.tsx';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (fn: () => unknown) => void fn(),
}));
const answer = vi.fn();
vi.mock('../../domains/sessions/components/PermissionButtons.tsx', () => ({
  PermissionButtons: () => null,
  usePermissionAnswer: () => ({ answer }),
}));

const req = {
  id: 'p1',
  sessionId: 's',
  kind: 'shell',
  title: 'Run tests',
  detail: { command: 'npm test' },
  options: [
    { id: 'allow', label: 'Allow', kind: 'allow_once' },
    { id: 'deny', label: 'Deny', kind: 'reject_once' },
  ],
} as unknown as PermissionRequest;

/** What had the keyboard: `inside` names the container it sits in, `value` is the text in a field. */
const element = (value?: string, inside?: string) => ({
  value,
  textContent: '',
  matches: () => value !== undefined,
  closest: (selector: string) => (inside && selector.includes(inside) ? {} : null),
});

afterEach(() => {
  vi.unstubAllGlobals();
  answer.mockClear();
});

function press(key: 'Enter' | 'Backspace', target: unknown, mod: 'metaKey' | 'ctrlKey' = 'metaKey') {
  let listener: (e: unknown) => void = () => {};
  vi.stubGlobal('window', {
    addEventListener: (_: string, fn: typeof listener) => {
      listener = fn;
    },
    removeEventListener: () => {},
  });
  PermissionCard({ req, provider: 'claude', cwdLabel: 'repo', keys: true });
  const preventDefault = vi.fn();
  listener({ key, [mod]: true, repeat: false, target, preventDefault });
  return preventDefault;
}

it('leaves Ctrl/⌘ Backspace to a field that has text to delete', () => {
  for (const mod of ['metaKey', 'ctrlKey'] as const) {
    const preventDefault = press('Backspace', element('fix the tests'), mod);
    expect(preventDefault).not.toHaveBeenCalled();
  }
  expect(answer).not.toHaveBeenCalled();
});

it('answers nothing from the terminal or from a dialog over the chat', () => {
  for (const inside of ['.xterm-host', '[role="dialog"]']) {
    press('Backspace', element('', inside), 'ctrlKey');
    press('Enter', element('', inside));
  }
  expect(answer).not.toHaveBeenCalled();
});

it('still takes the shortcuts from the empty composer and the page', () => {
  press('Backspace', element(''));
  press('Backspace', element());
  press('Enter', element('half a sentence'));
  expect(answer.mock.calls).toEqual([['deny'], ['deny'], ['allow']]);
});
