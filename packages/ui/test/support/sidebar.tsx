import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import '../../src/tabs/agent/agent.css';

import type { SessionSummary, SessionTask } from '@aieditor/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { PortalPopover } from '../../src/design/Popover.tsx';
import { Composer } from '../../src/tabs/agent/Composer.tsx';
import { writeRepoFolds } from '../../src/tabs/agent/scope.ts';
import { SidebarHead } from '../../src/tabs/agent/sidebar/SidebarHead.tsx';
import { TaskList } from '../../src/tabs/agent/sidebar/TaskList.tsx';
import { useSidebarState } from '../../src/tabs/agent/sidebar/useSidebarState.ts';
import { FakeApi } from './fakeApi.ts';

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
// Chrome's DOM dump can finish before its next frame. Deliver the resize notifications
// synchronously while letting Chrome lay out the real textarea, mirror and popover.
function captureResizes() {
  const nativeObserver = globalThis.ResizeObserver;
  const observers = new Set<TestObserver>();
  class TestObserver implements ResizeObserver {
    constructor(readonly callback: ResizeObserverCallback) {}
    observe() {
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
    }
    unobserve() {
      this.disconnect();
    }
  }
  globalThis.ResizeObserver = TestObserver;
  return {
    observers,
    notifyResize: () => {
      for (const observer of observers) observer.callback([], observer);
    },
    restore: () => {
      globalThis.ResizeObserver = nativeObserver;
    },
  };
}

async function checkComposer() {
  const { observers, notifyResize, restore } = captureResizes();
  const api = new FakeApi().answer('skills.list', () => []);
  api.state = 'open';
  const area = document.createElement('div');
  area.style.cssText = 'position:absolute;top:0;left:0;width:560px';
  document.body.append(area);
  const composer = createRoot(area);
  await act(async () => {
    composer.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <Composer
          placeholder="Message"
          mode="accept-edits"
          info={undefined}
          provider="codex"
          working={false}
          picker={null}
          onMode={() => {}}
          onSend={() => false}
        />
      </ApiContext.Provider>,
    );
  });
  const field = area.querySelector('textarea')!;
  act(() => {
    field.focus();
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setValue.call(field, `${'words before the slash '.repeat(3)}/`);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const layer = area.querySelector<HTMLElement>('.ag-slash-layer')!;
  const mark = layer.querySelector('span')!;
  const menu = document.querySelector<HTMLElement>('[data-testid="slash-menu"]')!;
  const slashVisibility = getComputedStyle(layer).visibility;
  const host = document.body.getBoundingClientRect();
  const before = mark.getBoundingClientRect();
  act(() => notifyResize());
  area.style.width = '240px';
  act(() => notifyResize());
  const after = mark.getBoundingClientRect();
  const slashFollowsResize =
    layer.clientWidth === field.clientWidth &&
    after.top > before.top &&
    Math.abs(Number.parseFloat(menu.style.top) - (after.bottom - host.top + 6)) < 1;
  act(() => field.blur());
  const slashResizeStopped = !layer.isConnected && observers.size === 0;
  act(() => composer.unmount());
  area.remove();
  restore();
  return { slashVisibility, slashFollowsResize, slashResizeStopped };
}

/** Removes the first task, fails on the second, then removes the last one. */
async function checkTaskRemoval() {
  const area = document.body.appendChild(document.createElement('div'));
  const list = createRoot(area);
  const errors: string[] = [];
  const opened: string[] = [];
  let open = ['a', 'b', 'c'].map(
    (title): SessionTask => ({ id: title, title, criteria: [], completed: false }) as unknown as SessionTask,
  );
  const render = () =>
    list.render(
      <ApiContext.Provider
        value={{ api: new FakeApi() as unknown as ApiClient, conn: 'open', toast: (t) => errors.push(t) }}
      >
        <TaskList
          name="Shop"
          tasks={{
            open,
            finished: [],
            add: async () => {
              throw new Error('not used');
            },
            remove: async (task) => {
              if (task.title === 'b') throw new Error('offline');
              open = open.filter((t) => t !== task);
              render();
            },
          }}
          needs={0}
          onOpen={(t) => opened.push(t.title)}
          onClose={() => {}}
          rowRef={() => {}}
          backRef={null}
          addRef={null}
        />
      </ApiContext.Provider>,
    );
  await act(async () => render());
  const removed = async (title: string) => {
    await act(async () => area.querySelector<HTMLButtonElement>(`[aria-label="Remove ${title}"]`)!.click());
    const focus = document.activeElement;
    return {
      left: [...area.querySelectorAll('[data-testid="task-row"]')].map((row) => row.textContent),
      focus: focus instanceof HTMLInputElement ? 'add' : focus?.textContent,
      errors: errors.length,
    };
  };
  const steps = [await removed('a'), await removed('b'), await removed('c')];
  act(() => list.unmount());
  area.remove();
  return { steps, opened };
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
    ...(await checkComposer()),
    removal: await checkTaskRemoval(),
  };
}
run()
  .then((result) => {
    document.body.textContent = JSON.stringify(result);
  })
  .catch((e) => {
    document.body.textContent = JSON.stringify({ error: String(e) });
  });
