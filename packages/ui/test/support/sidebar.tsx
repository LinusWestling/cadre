import type { SessionSummary } from '@aieditor/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkspaceInfo } from '../../src/tabs/agent/DraftChat.tsx';
import { writeRepoFolds } from '../../src/tabs/agent/scope.ts';
import { SidebarHead } from '../../src/tabs/agent/sidebar/SidebarHead.tsx';
import { useSidebarState } from '../../src/tabs/agent/sidebar/useSidebarState.ts';

const sessions = new Map(['last', 'next'].map((id) => [id, { id, repoId: 'repo' } as SessionSummary]));
const events: unknown[] = [];
let open: boolean | undefined;
function Sidebar({ selected }: { selected: string | null }) {
  const ui = useSidebarState(selected, selected ? sessions : new Map(), selected !== null);
  open = ui.repoFolds.repo?.open;
  return (
    <>
      <SidebarHead
        filter={ui.filter}
        automation={{ active: false, open: () => events.push('automations') }}
        onNew={() => events.push('new')}
        onPlusMenu={(x, y) => events.push([x, y])}
        menuOpen={false}
      />
      <WorkspaceInfo ownWt />
    </>
  );
}

const root = createRoot(document.querySelector('#root')!);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function show(selected: string | null) {
  act(() => root.render(<Sidebar selected={selected} />));
  return open;
}
async function run() {
  writeRepoFolds({ repo: true });
  const folds = [show(null), show('last'), show('next')];
  const plus = document.querySelector<HTMLButtonElement>('[data-testid="new-session-btn"]')!;
  const rect = plus.getBoundingClientRect();
  plus.click();
  const context = (clientX = 0, clientY = 0) =>
    plus.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }));
  const key = (key: string) =>
    plus.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const defaults = [context(42, 72), key('ArrowDown'), context(), key('ArrowUp')];
  const info = document.querySelector<HTMLButtonElement>('.ag-cmp-busy')!;
  const tip = () => document.querySelector('[role=tooltip]');
  const mouse = (node: Element, type: string) =>
    act(() => {
      node.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
  mouse(info, 'mouseover');

  mouse(info, 'mouseout');
  await wait(40);
  if (tip()) mouse(tip()!, 'mouseover');
  await wait(350);
  const hovered = !!tip();
  if (tip()) mouse(tip()!, 'mouseout');
  await wait(350);
  const left = !!tip();
  act(() => info.focus());
  mouse(info, 'mouseout');
  await wait(350);
  const focused = !!tip();
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  return {
    folds,
    events,
    defaults,
    below: [rect.left, rect.bottom + 4],
    hovered,
    left,
    focused,
    escaped: !tip(),
  };
}
run()
  .then((result) => {
    document.body.textContent = JSON.stringify(result);
  })
  .catch((e) => {
    document.body.textContent = JSON.stringify({ error: String(e) });
  });
