import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import { TaskGroupButton, useTaskNavigation } from '../../src/tabs/agent/sidebar/TaskNavigation.tsx';
import '../../src/tabs/agent/agent.css';

import type { AgentBackendInfo, Automation, Connector } from '@aieditor/shared';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { MessageBubble } from '../../src/domains/sessions/components/MessageBubble.tsx';
import { QuickAppearance } from '../../src/domains/settings/QuickAppearance.tsx';
import { Automations } from '../../src/tabs/agent/automations/Automations.tsx';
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
const codex: AgentBackendInfo = {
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
};
/** Write an automation that names a service, connect it on the way, and keep the text through failures. */
async function checkAutomations() {
  let jobs: Automation[] = [
    {
      name: 'Existing',
      enabled: true,
      repoId: 'repo',
      prompt: 'Tidy up',
      provider: 'codex',
      mode: 'accept-edits',
      schedule: { kind: 'interval', hours: 6, time: '08:00', day: 1 },
      id: 'one',
      revision: 1,
      nextAt: Date.now() + 1e6,
    },
  ];
  let connectors: Connector[] = [];
  api.answer('connectors.list', () => connectors);
  api.answer('connectors.test', () => ({ ok: true, kind: 'ok', message: 'Connected', tools: [] }));
  api.answer('connectors.save', ({ connector }) => {
    const { name, url } = connector as { name: string; url: string };
    connectors = [{ name, url, transport: 'http', enabled: true, env: [], headers: ['Authorization'] }];
    return connectors;
  });
  api.answer('automations.list', () => {
    throw new Error('Offline');
  });
  const area = document.createElement('div');
  document.body.append(area);
  const root = createRoot(area);
  flushSync(() =>
    root.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast: () => {} }}>
        <Automations agents={[codex]} sessions={[]} onOpenSession={() => {}} />
      </ApiContext.Provider>,
    ),
  );
  const click = async (button: HTMLElement | null | undefined) => {
    flushSync(() => button?.click());
    await flush();
  };
  const named = (text: string) =>
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  const write = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
    flushSync(() => {
      const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!;
      set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const prompt = () => area.querySelector<HTMLTextAreaElement>('[data-testid=automation-prompt]');
  const pill = () => area.querySelector('[data-testid=automation-integration]')?.textContent;
  const pressEsc = () =>
    flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));

  await flush();
  const offline = !named('New') && area.textContent?.includes('Offline');
  api.answer('automations.list', () => ({ jobs, runs: [] }));
  await click(named('Retry'));
  await click(named('New'));
  const text = 'Check PostHog for a drop in sign-ups';
  write(prompt()!, text);
  await click(area.querySelector<HTMLElement>('[data-testid=agent-picker]'));
  await click(document.querySelector<HTMLElement>('[data-testid=model-mock-reasoning]'));
  pressEsc();

  // Named but not connected: Create asks for the key first, and closing that loses nothing.
  const asked = pill() === 'PostHog · Connect';
  await click(named('Create'));
  const key = () => document.querySelector<HTMLInputElement>('[data-testid=connector-secret]');
  const opened = !!key() && api.callsOf('automations.save') === 0;
  pressEsc();
  document.body.dataset.dismiss = String(opened && !key() && prompt()?.value === text);
  await click(named('Create'));
  write(key()!, 'mock-key');
  flushSync(() => key()!.form!.requestSubmit());
  await flush();
  await flush();
  document.body.dataset.connect = String(offline && asked && !key() && pill() === 'PostHog');

  // The connection drops and a save is refused: the text stays, and the same button saves it.
  api.setState('connecting');
  api.setState('open');
  await flush();
  api.answer('automations.save', () => {
    throw new Error('Disk full');
  });
  await click(named('Create'));
  const kept = prompt()?.value === text && area.querySelector('[role=alert]')?.textContent;
  api.answer('automations.save', ({ input }) => {
    const job = { ...input, id: 'two', revision: 1, nextAt: Date.now() + 1e6 };
    jobs = [...jobs, job];
    return job;
  });
  await click(named('Try again'));
  await flush();
  document.body.dataset.saved = String(
    kept && kept.includes('Disk full') && !prompt() && area.querySelectorAll('.auto-open').length === 2,
  );
  const [, last] = api.calls.filter((c) => c.method === 'automations.save');
  const input = (last?.params as { input: Automation } | undefined)?.input;
  document.body.dataset.picker = String(
    input?.model === 'mock-reasoning' &&
      input.backend === 'codex-acp' &&
      input.effort === 'high' &&
      input.integration === 'posthog',
  );

  // Another window changed it: the first try says so, and the next one saves this text.
  const back = () => click(area.querySelector<HTMLElement>('.auto-back'));
  const rows = Array.from(area.querySelectorAll<HTMLElement>('.auto-open'));
  await click(rows.find((row) => row.textContent?.includes('Existing')));
  write(prompt()!, 'Mine');
  jobs = jobs.map((job) => (job.id === 'one' ? { ...job, prompt: 'Theirs', revision: 2 } : job));
  api.emit('automations.changed', { jobs, runs: [] });
  await flush();
  api.answer('automations.save', ({ input, existing }) => {
    const old = jobs.find((job) => job.id === existing?.id);
    if (existing && old?.revision !== existing.revision) throw new Error('It was changed');
    const job = { ...input, id: old?.id ?? 'three', revision: (old?.revision ?? 0) + 1, nextAt: 1 };
    jobs = old ? jobs.map((j) => (j === old ? job : j)) : [...jobs, job];
    return job;
  });
  await click(named('Save'));
  const told = area.querySelector('[role=alert]')?.textContent?.includes('It was changed');
  await click(named('Try again'));
  await flush();
  const replaced = jobs[0]?.prompt === 'Mine' && !named('Save');

  // A message about one text is not shown on the next one.
  write(prompt()!, 'Again');
  jobs = jobs.map((job) => (job.id === 'one' ? { ...job, prompt: 'Theirs', revision: 9 } : job));
  api.emit('automations.changed', { jobs, runs: [] });
  await flush();
  await click(named('Save'));
  const failed = !!area.querySelector('[role=alert]');
  await back();
  await click(named('New'));
  const clean = failed && !area.querySelector('[role=alert]');

  // Typed while it is being created: kept, as a change to what now exists.
  write(prompt()!, 'First words');
  const answer = api.answers.get('automations.save')!;
  let finish = () => {};
  api.answers.set(
    'automations.save',
    (params) =>
      new Promise((resolve) => {
        finish = () => resolve(answer(params));
      }),
  );
  await click(named('Create'));
  write(prompt()!, 'First words and more');
  const held = area.querySelector<HTMLButtonElement>('.auto-back')?.disabled;
  finish();
  await flush();
  await flush();
  const typed = held && prompt()?.value === 'First words and more' && !!named('Save');

  // Deleted elsewhere while it is open: there is a way out, with the text.
  jobs = jobs.filter((job) => job.id !== 'three');
  api.emit('automations.changed', { jobs, runs: [] });
  await flush();
  const gone = area.textContent?.includes('was deleted') && !!named('Automations');
  await click(named('Use the text in a new one'));
  document.body.dataset.kept = String(
    told && replaced && clean && typed && gone && prompt()?.value === 'First words and more',
  );
  if (document.body.dataset.kept !== 'true')
    document.body.dataset.why = JSON.stringify({ told, replaced, clean, typed, gone, text: prompt()?.value });
  root.unmount();
  area.remove();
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
void checkTasks().then(checkAutomations).then(checkQuickAppearance);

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
