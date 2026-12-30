import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import '../../src/tabs/plan/board.css';
import { TaskGroupButton, useTaskNavigation } from '../../src/tabs/agent/sidebar/TaskNavigation.tsx';
import { PlanTab } from '../../src/tabs/plan/PlanTab.tsx';
import '../../src/tabs/agent/agent.css';

import { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { useAutomations } from '../../src/domains/automations/data.ts';
import { Filter } from '../../src/domains/plan/Fields.tsx';
import { IssueAccess } from '../../src/features/settings/IssueAccess.tsx';
import { AutomationEditor } from '../../src/tabs/agent/automations/AutomationEditor.tsx';
import { automationDraft } from '../../src/tabs/agent/automations/model.ts';
import { FakeApi, flush } from './fakeApi.ts';

function Fixture() {
  const [tag, setTag] = useState('');
  return (
    <Filter value={tag} items={[{ tags: ['one'] }, { tags: ['One', 'two'] }]} onChange={setTag}>
      <input type="search" aria-label="Search" />
    </Filter>
  );
}
flushSync(() => createRoot(document.querySelector('main')!).render(<Fixture />));
const trigger = document.querySelector<HTMLButtonElement>('.plan-select')!;
const options = document.querySelector<HTMLFieldSetElement>('.plan-options')!;
flushSync(() => trigger.click());
const counts = Array.from(options.children, (b) => b.textContent);
flushSync(() => (options.children[1] as HTMLButtonElement).click());
const selected = options.hidden && document.activeElement === trigger;
flushSync(() => trigger.click());
(options.children[0] as HTMLButtonElement).focus();
flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
const escaped = options.hidden && document.activeElement === trigger;
flushSync(() => trigger.click());
flushSync(() => document.querySelector<HTMLInputElement>('main input')!.focus());
document.body.dataset.filter = String(
  counts.join('|') === 'All tags2|#One2|#two1' &&
    trigger.textContent === '#One' &&
    selected &&
    escaped &&
    options.hidden &&
    document.activeElement === document.querySelector('main input'),
);

const board = document.createElement('div');
board.className = 'plan-board';
board.style.width = '1894px';
board.style.height = '360px';
document.body.append(board);
const lanes = document.createElement('div');
lanes.className = 'board-lanes';
board.append(lanes);
const addLane = () => {
  const lane = document.createElement('section');
  lane.className = 'board-lane';
  lanes.append(lane);
  return lane;
};
const first = addLane();
for (let i = 1; i < 4; i++) addLane();
const width = first.offsetWidth;
addLane();
const last = addLane();
lanes.scrollLeft = lanes.scrollWidth;
document.body.dataset.board = String(
  first.offsetWidth === width &&
    lanes.scrollLeft > 0 &&
    last.getBoundingClientRect().right <= lanes.getBoundingClientRect().right,
);

const api = new FakeApi();
api.state = 'open';
let github = false;
let sentry = false;
let mcp: string[] = [];
let managed: string | undefined;
const snapshot = () => ({ jobs: [], runs: [], access: { github, sentry, mcp } });
api.answer('automations.list', snapshot);
api.answer('automations.access', (params) => {
  if (params.service === 'github') github = params.enabled;
  else sentry = params.token === 'mock-token';
  api.emit('automations.changed', snapshot());
  return null;
});
api.answer('automations.save', ({ input }) => ({ ...input, id: 'test', revision: 1, nextAt: 1 }));
function Editor() {
  const { access, loaded, confirmed, error, retry, busy, save, setAccess } = useAutomations();
  return (
    <AutomationEditor
      startingDraft={automationDraft('repo', {
        name: 'Issues',
        prompt: 'Triage',
        source: { kind: 'github', project: 'acme/shop' },
      })}
      existing={undefined}
      repos={[{ id: 'repo', label: 'Shop' }]}
      connectors={['posthog-prod', 'sentry']}
      access={loaded ? access : undefined}
      onAccess={setAccess}
      accessError={error}
      onRetry={retry}
      busy={busy || !confirmed}
      saving={false}
      onCancel={() => {}}
      onIntegrations={(name) => {
        managed = name;
      }}
      onSave={(input) => void save(input)}
    />
  );
}
async function checkAccess() {
  const area = document.createElement('div');
  document.body.append(area);
  const root = createRoot(area);
  const render = (settings: boolean) =>
    flushSync(() =>
      root.render(
        <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
          {settings ? <IssueAccess /> : <Editor />}
        </ApiContext.Provider>,
      ),
    );
  const toggle = () => area.querySelector<HTMLButtonElement>('[role=switch]')!;
  const submit = () => area.querySelector<HTMLButtonElement>('[type=submit]')!;
  api.answer('automations.list', () => {
    throw new Error('Offline');
  });
  render(false);
  await flush();
  const unavailable = !toggle() && !area.textContent?.includes('Access off') && submit().disabled;
  api.answer('automations.list', snapshot);
  const retry = Array.from(area.querySelectorAll('button')).find((b) => b.textContent === 'Retry')!;
  flushSync(() => retry.click());
  await flush();
  const blocked = submit().disabled;
  render(true);
  flushSync(() => toggle().click());
  await flush();
  render(false);
  await flush();
  const enabled =
    !submit().disabled &&
    toggle().getAttribute('aria-checked') === 'true' &&
    !area.textContent?.includes('Access off');
  const before = toggle();
  let resume!: () => void;
  api.answer(
    'automations.list',
    () =>
      new Promise((resolve) => {
        resume = () => resolve(snapshot());
      }),
  );
  api.setState('connecting');
  api.setState('open');
  await flush();
  const stable =
    toggle() === before &&
    before.disabled &&
    before.getAttribute('aria-checked') === 'true' &&
    submit().disabled;
  resume();
  api.answer('automations.list', snapshot);
  await flush();
  flushSync(() => submit().click());
  await flush();
  flushSync(() => toggle().click());
  await flush();
  const revoked = submit().disabled;
  render(true);
  document.body.dataset.access = String(
    unavailable &&
      blocked &&
      enabled &&
      stable &&
      api.callsOf('automations.save') === 1 &&
      revoked &&
      toggle().getAttribute('aria-checked') === 'false',
  );
  render(false);
  await flush();
  const pick = (label: string, value: string) =>
    flushSync(() => {
      const select = area.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const clickLabel = (label: string) =>
    flushSync(() =>
      Array.from(area.querySelectorAll('button'))
        .find((b) => b.textContent === label)!
        .click(),
    );
  pick('Integration', 'sentry');
  mcp = ['sentry'];
  api.emit('automations.changed', snapshot());
  await flush();
  const separate = submit().disabled;
  clickLabel('Connect');
  const field = document.querySelector<HTMLInputElement>('input[type=password]')!;
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'mock-token');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  flushSync(() => field.form!.requestSubmit());
  await flush();
  const connected = !submit().disabled && !field.isConnected && api.callsOf('automations.save') === 1;
  render(true);
  const saved = area.textContent?.includes('Token saved');
  clickLabel('Disconnect');
  api.answer('automations.list', () => {
    throw new Error('Refresh failed');
  });
  api.setState('offline');
  api.setState('open');
  await flush();
  const dialog = area.querySelector('[role=dialog]')!;
  const cancellable =
    dialog.querySelector<HTMLButtonElement>('.danger')?.disabled &&
    !dialog.querySelector<HTMLButtonElement>('.btn:not(.danger)')!.disabled;
  flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  document.body.dataset.dismiss = String(
    cancellable && !dialog.isConnected && area.textContent?.includes('Retry'),
  );
  api.answer('automations.list', snapshot);
  clickLabel('Retry');
  await flush();
  render(false);
  await flush();
  pick('Integration', 'mcp');
  pick('Connection', 'posthog-prod');
  clickLabel('Manage access');
  const named = managed === 'posthog-prod' && submit().disabled;
  mcp = ['posthog-prod'];
  api.emit('automations.changed', snapshot());
  await flush();
  const enabledMcp = !submit().disabled;
  mcp = [];
  api.emit('automations.changed', snapshot());
  await flush();
  document.body.dataset.integrations = String(
    separate && connected && saved && named && enabledMcp && submit().disabled,
  );
  root.unmount();
}

const group = { repoId: 'checkout', name: 'Shop' };
function Tasks() {
  const pins = Array.from({ length: 24 }, (_, i) => ({
    repoId: 'repo',
    chatId: 'chat',
    task: {
      id: String(i),
      title: 'Long task title '.repeat(5) + i,
      criteria: [],
      completed: false,
      revision: 1,
      sessionIds: [],
    },
  }));
  const { inspector, open } = useTaskNavigation(new Map([[group.repoId, pins]]), () => {});
  return (
    <>
      <aside className="panel side sx" hidden={!!inspector}>
        <TaskGroupButton group={group} count={pins.length} open={open} />
      </aside>
      {inspector && <aside className="panel side sx">{inspector}</aside>}
    </>
  );
}
async function checkTasks() {
  const area = document.createElement('div');
  area.className = 'sx-wrap';
  area.style.width = '240px';
  area.style.height = '420px';
  document.body.append(area);
  const root = createRoot(area);
  flushSync(() =>
    root.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <Tasks />
      </ApiContext.Provider>,
    ),
  );
  const button = (selector: string) => area.querySelector<HTMLButtonElement>(selector)!;
  const click = (selector: string) => flushSync(() => button(selector).click());
  const pressEscape = () =>
    flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  const trigger = button('.sx-tasks');
  const collapsed = area.querySelectorAll('button').length === 1 && trigger.textContent?.includes('24');
  click('.sx-tasks');
  const focused = document.activeElement === button('[data-testid=inspector-chats]');
  const list = button('.ti-list');
  const rows = area.querySelectorAll('.ti-row');
  const fits =
    list.scrollWidth <= list.clientWidth &&
    list.scrollHeight > list.clientHeight &&
    rows[23].getBoundingClientRect().bottom <=
      button('[data-testid=inspector-board]').getBoundingClientRect().top;
  click('.ti-row');
  const detail = button('.ti-detail-body');
  const inline =
    !area.querySelector('[role=dialog]') && detail.scrollWidth <= detail.clientWidth && list.hidden;
  api.answer('session.archiveTask', () => {
    throw new Error('Revision changed');
  });
  click('[data-testid=inspector-archive]');
  await flush();
  const retry = button('[data-testid=inspector-retry]');
  api.answer('session.archiveTask', () => null);
  flushSync(() => retry.click());
  await flush();
  const recovered = api.callsOf('session.archiveTask') === 2 && !area.querySelector('[role=alert]');
  const project = {
    id: 'repo',
    name: 'Shop',
    kind: 'repo' as const,
    path: '/shop',
    mainPath: '/shop',
    isWorktree: false,
    head: { branch: null, oid: null, upstream: null, ahead: 0, behind: 0 },
  };
  let resolve!: () => void;
  api.answer(
    'repo.get',
    () =>
      new Promise((done) => {
        resolve = () => done(project);
      }),
  );
  click('[data-testid=inspector-show-board]');
  pressEscape();
  resolve();
  await flush();
  const cancelled = !document.body.dataset.tab && !document.body.dataset.repo;
  api.answer('repo.get', () => project);
  click('.ti-row');
  click('[data-testid=inspector-show-board]');
  await flush();
  const destination = document.body.dataset.tab;
  const plan = document.createElement('div');
  plan.style.cssText = 'display:flex;width:720px;height:540px';
  document.body.append(plan);
  api.answer('plan.access', () => ({ boards: {}, notes: 'none', todos: 'none', revision: 1 }));
  api.answer('plan.listTodos', () => []);
  api.answer('session.list', () => []);
  api.answer('session.board', () => ({
    repoId: 'repo',
    version: 1,
    revision: 1,
    archived: [],
    bindings: {},
    columns: Array.from({ length: 6 }, (_, i) => ({
      id: String(i),
      role: 'custom' as const,
      name: 'Column ' + i,
      taskIds: i === 5 ? ['0'] : [],
    })),
    tasks: {
      '0': { id: '0', title: 'Last lane', criteria: [], sessionIds: [], completed: false, revision: 1 },
    },
  }));
  const planRoot = createRoot(plan);
  flushSync(() =>
    planRoot.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <PlanTab />
      </ApiContext.Provider>,
    ),
  );
  await flush();
  await flush();
  const shown =
    plan.querySelector('[data-card="0"] .board-face') === document.activeElement &&
    (plan.querySelector('.board-lanes')?.scrollLeft ?? 0) > 0;
  flushSync(() => plan.querySelector<HTMLButtonElement>('[aria-label="Back to chat"]')?.click());
  planRoot.unmount();
  pressEscape();
  const returned = document.activeElement === rows[0];
  pressEscape();
  document.body.dataset.tasks = String(
    collapsed &&
      focused &&
      recovered &&
      fits &&
      inline &&
      shown &&
      cancelled &&
      document.body.dataset.repo === 'checkout' &&
      destination === 'plan' &&
      document.body.dataset.tab === 'agent' &&
      returned &&
      document.activeElement === trigger,
  );
  root.unmount();
}
void checkTasks().then(checkAccess);
