import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import { TaskGroupButton, useTaskNavigation } from '../../src/tabs/agent/sidebar/TaskNavigation.tsx';
import '../../src/tabs/agent/agent.css';

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { useAutomations } from '../../src/domains/automations/data.ts';
import { MessageBubble } from '../../src/domains/sessions/components/MessageBubble.tsx';
import { QuickAppearance } from '../../src/domains/settings/QuickAppearance.tsx';
import { IssueAccess } from '../../src/features/settings/IssueAccess.tsx';
import { AutomationEditor } from '../../src/tabs/agent/automations/AutomationEditor.tsx';
import { automationDraft } from '../../src/tabs/agent/automations/model.ts';
import { FakeApi, flush } from './fakeApi.ts';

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
flushSync(() => bubbleRoot.unmount());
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
    list.scrollWidth <= list.clientWidth && list.scrollHeight > list.clientHeight && rows.length === 24;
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
  pressEscape();
  const returned = document.activeElement === rows[0];
  pressEscape();
  document.body.dataset.tasks = String(
    collapsed && focused && recovered && fits && inline && returned && document.activeElement === trigger,
  );
  root.unmount();
}
void checkTasks().then(checkAccess).then(checkQuickAppearance);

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
