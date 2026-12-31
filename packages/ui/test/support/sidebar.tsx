import type { SessionSummary } from '@aieditor/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { PortalPopover } from '../../src/design/Popover.tsx';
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
    <SidebarHead
      filter={ui.filter}
      automation={{ active: false, open: () => events.push('automations') }}
      onNew={() => events.push('new')}
      onPlusMenu={(x, y) => events.push([x, y])}
      menuOpen={false}
    />
  );
}

const root = createRoot(document.querySelector('#root')!);
function show(selected: string | null) {
  act(() => root.render(<Sidebar selected={selected} />));
  return open;
}
/** Where a menu opens for a slash at `y` in a tall composer. */
function menuAt(y: number) {
  const at = (style: string) => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = `position:fixed;left:100px;${style}`;
    return el;
  };
  const composer = at('top:20px;width:600px;height:540px');
  const slash = at(`top:${y}px;width:8px;height:20px`);
  const menu = createRoot(at(''));
  act(() =>
    menu.render(
      <PortalPopover anchor={composer} from={slash} width={300} fit={200} onClose={() => {}} testId="menu">
        Skills
      </PortalPopover>,
    ),
  );
  const { top, bottom } = document.querySelector<HTMLElement>('[data-testid="menu"]')!.style;
  act(() => menu.unmount());
  return { top, bottom };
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
  return {
    menus: [menuAt(60), menuAt(500)],
    folds,
    events,
    defaults,
    below: [rect.left, rect.bottom + 4],
  };
}
run()
  .then((result) => {
    document.body.textContent = JSON.stringify(result);
  })
  .catch((e) => {
    document.body.textContent = JSON.stringify({ error: String(e) });
  });
