import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import '../../src/domains/plan/board.css';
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
import { MessageBubble } from '../../src/domains/sessions/components/MessageBubble.tsx';
import { QuickAppearance } from '../../src/domains/settings/QuickAppearance.tsx';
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
const modelOptions = [{ id: 'mock-reasoning', label: 'Mock reasoning' }];
api.answer('agents.models', () => modelOptions);
const bubbles = document.createElement('div');
document.body.append(bubbles);
const bubbleRoot = createRoot(bubbles);
flushSync(() =>
  bubbleRoot.render(
    <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
      {['first', 'second'].map((text) => (
        <MessageBubble key={text} className="ag-bubble me" copy={{ text, label: 'Copy message' }}>
          {text}
        </MessageBubble>
      ))}
    </ApiContext.Provider>,
  ),
);
const [one, two] = bubbles.querySelectorAll('button');
const resting = getComputedStyle(one!).opacity === '0' && getComputedStyle(one!).pointerEvents === 'none';
const firstMessage = bubbles.firstElementChild as HTMLElement;
const height = bubbles.offsetHeight;
firstMessage.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }));
const tapped = getComputedStyle(one!).opacity === '1';
one!.focus();
document.body.dataset.chatCopy = String(
  tapped &&
    resting &&
    getComputedStyle(one!).opacity === '1' &&
    getComputedStyle(two!).opacity === '0' &&
    bubbles.offsetHeight === height,
);
const wrapper = document.createElement('div');
wrapper.className = 'phone app';
bubbles.before(wrapper);
wrapper.append(bubbles);
bubbles.className = 'ptranscript';
firstMessage.className = 'msg me';
if (Number.parseFloat(getComputedStyle(firstMessage).paddingRight) < 42)
  document.body.dataset.chatCopy = 'false';
flushSync(() => bubbleRoot.unmount());
wrapper.remove();
bubbles.remove();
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
      agents={[
        {
          provider: 'codex',
          backend: 'codex-acp',
          installed: true,
          mock: true,
          login: { status: 'signed-in', method: null },
          modes: [],
          capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: false },
          efforts: ['medium', 'high'],
          defaultEffort: 'high',
          models: modelOptions,
        },
      ]}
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
  const modelButton = area.querySelector<HTMLButtonElement>('[data-testid=agent-picker]')!;
  flushSync(() => modelButton.click());
  await flush();
  const modelRow = area.querySelector<HTMLButtonElement>('[data-testid=model-mock-reasoning]');
  flushSync(() => modelRow?.click());
  flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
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
  const savedJob = api.calls.find((c) => c.method === 'automations.save')?.params as
    | { input: { model?: string; backend?: string; effort?: string } }
    | undefined;
  document.body.dataset.picker = String(
    savedJob?.input.model === 'mock-reasoning' &&
      savedJob.input.backend === 'codex-acp' &&
      savedJob.input.effort === 'high',
  );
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
  api.answer('plan.listNotes', () => [
    {
      id: 'one',
      title: 'Release notes',
      repoId: 'repo',
      preview: 'Sample',
      tags: [],
      createdAt: 1,
      updatedAt: 2,
      archivedAt: null,
      revision: 1,
    },
  ]);
  api.answer('session.list', () => []);
  api.answer('session.listTasks', () => ({ boards: [], active: [], archived: [] }));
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
  const archive = plan.querySelector('.board-card-actions [aria-label^="Archive"]');
  const controls = plan.querySelector('.board-controls');
  const topRight =
    archive && controls && archive.getBoundingClientRect().bottom <= controls.getBoundingClientRect().top;
  flushSync(() => plan.querySelector<HTMLButtonElement>('[aria-label="Back to chat"]')?.click());
  plan.style.width = '1400px';
  const notesTab = Array.from(plan.querySelectorAll<HTMLButtonElement>('.plan-tools button')).find((b) =>
    b.textContent?.includes('Notes'),
  );
  flushSync(() => notesTab?.click());
  await flush();
  const bounds = (selector: string) => plan.querySelector(selector)?.getBoundingClientRect();
  const access = bounds('.plan-actions .access');
  const create = bounds('.plan-actions .btn.pri');
  const actions = bounds('.note-actions');
  const note = bounds('.note-row');
  document.body.dataset.planControls = String(
    !!(
      topRight &&
      access &&
      create &&
      Math.abs(access.top - create.top) < 4 &&
      access.left < create.left &&
      note &&
      actions &&
      actions.left > note.left + note.width / 2 &&
      actions.bottom <= note.bottom
    ),
  );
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
void checkTasks().then(checkAccess).then(checkPhone).then(checkQuickAppearance);

import { PhoneMain } from '../../src/features/phone/PhoneMain.tsx';
import '../../src/features/phone/phone.css';
import '../../src/features/phone/chat/chat.css';

async function checkPhone() {
  // The file fixture cannot replace its own URL with the app's root path.
  const replace = history.replaceState;
  history.replaceState = (state, title) => replace.call(history, state, title);
  const phone = document.createElement('div');
  phone.className = 'phone app';
  phone.style.cssText = 'position:fixed;inset:0;width:375px;height:680px';
  document.body.append(phone);
  const device = new FakeApi();
  device.state = 'open';
  device
    .answer('session.list', () => [])
    .answer('plan.listTodos', () => [])
    .answer('plan.listNotes', () => [])
    .answer('session.listTasks', () => ({ boards: [], active: [], archived: [] }))
    .answer('session.board', ({ repoId }) => ({
      repoId,
      version: 0,
      revision: 0,
      archived: [],
      bindings: {},
      tasks: {},
      columns: [{ id: 'backlog', name: 'Backlog', role: 'backlog', taskIds: [] }],
    }));
  const root = createRoot(phone, {
    onUncaughtError: (e) => {
      document.body.dataset.cause = String(e);
    },
  });
  const get = (s: string) => document.querySelector<HTMLElement>(s);
  const click = async (s: string) => {
    const el = get(s);
    if (!el) {
      document.body.dataset.missing = s;
      throw Error(s);
    }
    flushSync(() => el.click());
    await flush();
    await flush();
  };
  flushSync(() =>
    root.render(
      <ApiContext.Provider value={{ api: device as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <div className="pmain">
          <PhoneMain onUnpaired={() => {}} />
        </div>
      </ApiContext.Provider>,
    ),
  );
  await flush();
  const home =
    get('[data-testid=ph-repo]')?.textContent?.trim() === 'All' &&
    phone.querySelectorAll('.navrow button').length === 3 &&
    !get('[data-testid=ph-new-btn]')?.hasAttribute('disabled');
  await click('[data-testid=ph-plan]');
  for (const animation of phone.getAnimations({ subtree: true }))
    if (animation.effect?.getTiming().iterations === 1) animation.finish();
  const scope = get('.plan-filter');
  const fab = get('.plan-fab')?.getBoundingClientRect();
  const layout =
    scope?.textContent === 'All repositories' &&
    phone.querySelectorAll('.plan-phone .navrow button').length === 3 &&
    fab &&
    fab.right <= 375 &&
    fab.left > 260 &&
    fab.top > 550;
  await click('.plan-filter');
  await click('[role=menuitem]:last-child');
  const filtered = scope?.textContent === 'Shop';
  await click('.plan-tools .seg button:first-child');
  await click('.plan-fab');
  const todo = document.activeElement?.getAttribute('aria-label') === 'New to-do';
  await click('.plan-tools .seg button:nth-child(2)');
  await click('.plan-fab');
  const note = !!get('.plan-phone textarea') && !get('.plan-phone [aria-label^="Archive"]');
  await click('.plan-tools .seg button:last-child');
  await click('.plan-fab');
  const personal = get('.board-editor .plan-link')?.textContent === 'No repository';
  await click('.board-editor .plan-link');
  await click('[role=menuitem]:last-child');
  const linked = get('.board-editor .plan-link')?.textContent === 'Shop';
  await click('.board-editor .ft button');
  await click('.plan-phone [data-testid=ph-me]');
  const menu = !!get('[data-testid=ph-account-usage]');
  await click('[data-testid=ph-account-appearance]');
  await click('.look-swatches button:nth-child(3)');
  await click('[data-testid=apply-appearance]');
  const appearance = document.body.dataset.applied === 'yes';
  const permitted = !device.calls.some((c) => c.method === 'plan.access' || c.method === 'plan.syncStatus');
  document.body.dataset.phonePlan = String(
    !!(todo && note && home && layout && filtered && personal && linked && menu && appearance && permitted),
  );
  document.body.dataset.details = JSON.stringify({
    todo,
    note,
    home,
    layout,
    filtered,
    personal,
    linked,
    menu,
    appearance,
    permitted,
    fab,
  });
  history.replaceState = replace;
  root.unmount();
  phone.remove();
}

/** The profile menu's look controls save on click, and Undo saves only the previous value back. */
async function checkQuickAppearance() {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  const api = new FakeApi();
  flushSync(() =>
    root.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <QuickAppearance onMore={() => {}} />
      </ApiContext.Provider>,
    ),
  );
  const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === text);
  const click = async (text: string) => {
    flushSync(() => button(text)?.click());
    await flush();
  };
  const clean = !button('Undo');
  await click('Neon');
  const applied = document.body.dataset.look;
  await click('Undo');
  const undone = document.body.dataset.look;
  document.body.dataset.quickLook = String(
    clean &&
      applied === '{"skin":"neon"}' &&
      undone === '{"skin":"opaque"}' &&
      !button('Undo') &&
      box.contains(document.activeElement),
  );
  root.unmount();
  box.remove();
}
