import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import { TaskGroupButton, useTaskNavigation } from '../../src/tabs/agent/sidebar/TaskNavigation.tsx';
import '../../src/tabs/agent/agent.css';

import type {
  AgentBackendInfo,
  Automation,
  Connector,
  MethodParams,
  SessionSummary,
  SessionTask,
} from '@aieditor/shared';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { Pane } from '../../src/design/Pane.tsx';
import { MessageBubble } from '../../src/domains/sessions/components/MessageBubble.tsx';
import { useRepoTasks } from '../../src/domains/sessions/data.ts';
import { QuickAppearance } from '../../src/domains/settings/QuickAppearance.tsx';
import { showTask } from '../../src/state/reviewLink.ts';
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
function checkAutomationLayout(area: HTMLElement) {
  const pane = area.querySelector<HTMLElement>('.pane')!;
  const scroller = area.querySelector<HTMLElement>('.automations')!;
  const editor = area.querySelector<HTMLElement>('.auto-editor')!;
  const short = editor.getBoundingClientRect();
  const viewport = scroller.getBoundingClientRect();
  const close = (a: number, b: number) => Math.abs(a - b) < 1;
  const { dataset } = document.body;
  dataset.editorCentered = String(
    short.width < viewport.width &&
      short.height < viewport.height &&
      close(short.left - viewport.left, viewport.right - short.right) &&
      close(short.top - viewport.top, viewport.bottom - short.bottom),
  );

  const labelSize = (selector: string) => getComputedStyle(editor.querySelector(selector)!).fontSize;
  const agentSize = labelSize('.ag-picker .ell');
  dataset.editorPillSize = String(
    agentSize === labelSize('.auto-tool') && agentSize === labelSize('.auto-pick .ell'),
  );

  pane.style.height = '180px';
  const row = editor.querySelector('.auto-head')!.getBoundingClientRect();
  const cramped = scroller.getBoundingClientRect();
  const startsAtTop =
    close(editor.getBoundingClientRect().top, cramped.top) &&
    row.top >= cramped.top &&
    row.bottom <= cramped.bottom &&
    scroller.scrollTop === 0;
  scroller.scrollTop = scroller.scrollHeight;
  dataset.editorScroll = String(
    startsAtTop && scroller.scrollTop > 0 && close(editor.getBoundingClientRect().bottom, cramped.bottom),
  );
  scroller.scrollTop = 0;
  pane.style.height = '550px';
}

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
        <Pane style={{ width: 900, height: 550 }}>
          <Automations agents={[codex]} sessions={[]} onOpenSession={() => {}} />
        </Pane>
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
  checkAutomationLayout(area);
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

/** The user's task list: the sidebar gives way to it, and everything in it works by keyboard and on failure. */
let list: SessionTask[] = Array.from({ length: 24 }, (_, i) => ({
  id: `t${i}`,
  title: 'Long task title '.repeat(5) + i,
  criteria: i ? [] : ['one', 'two'].map((text) => ({ text, met: false, evidence: '' })),
  completed: false,
  revision: i + 1,
  sessionIds: [],
}));
let version = 24;
const archivedTasks: SessionTask[] = [];
const snapshot = () => ({
  versions: { repo: version },
  active: list.map((task) => ({ repoId: 'repo', task })),
  archived: archivedTasks.map((task) => ({ repoId: 'repo', task })),
});
const saveTask = ({ taskId, revision, title, criteria, completed }: MethodParams<'session.saveTask'>) => {
  const id = taskId ?? `new${version}`;
  if (taskId && list.find((t) => t.id === id)?.revision !== revision) throw new Error('changed');
  const task: SessionTask = { id, title, criteria, completed, sessionIds: [], revision: ++version };
  list = taskId ? list.map((t) => (t.id === id ? task : t)) : [...list, task];
  api.emit('session.tasksChanged', snapshot());
  return task;
};
const chat = { id: 'c', repoId: 'checkout', taskRepoId: 'repo', title: 'Chat' } as SessionSummary;
const group = { repoId: 'checkout', name: 'Shop', sessions: [chat], needs: 1 };
function Tasks() {
  const { active } = useRepoTasks();
  const { chats, open, pane } = useTaskNavigation([{ g: group }]);
  return (
    <>
      <Pane as="aside" ref={chats} className="side sx" hidden={!!pane}>
        <TaskGroupButton group={group} active={active} open={open} />
      </Pane>
      {pane && (
        <Pane as="aside" className="side sx">
          {pane}
        </Pane>
      )}
    </>
  );
}
async function checkTasks() {
  const area = document.createElement('div');
  area.className = 'sx-wrap';
  area.style.width = '240px';
  area.style.height = '420px';
  // Menus open in the app window.
  const host = document.createElement('div');
  host.className = 'win app';
  host.append(area);
  document.body.append(host);
  const root = createRoot(area);
  const toasts: { text: string; undo?: () => void }[] = [];
  const toast = (text: string, _tone?: string, action?: { run: () => void }) =>
    void toasts.push({ text, ...(action && { undo: action.run }) });
  api.answer('session.listTasks', snapshot).answer('session.saveTask', saveTask);
  const refuse = () => {
    throw new Error('offline');
  };
  flushSync(() =>
    root.render(
      <ApiContext.Provider value={{ api: api as unknown as ApiClient, conn: 'open', toast }}>
        <Tasks />
      </ApiContext.Provider>,
    ),
  );
  await flush();
  const failed: string[] = [];
  const $ = <T extends HTMLElement = HTMLButtonElement>(selector: string) => area.querySelector<T>(selector)!;
  const click = async (target: string | (() => HTMLElement | null | undefined)) => {
    const el = await until(() => (typeof target === 'string' ? $(target) : target()));
    if (!el) throw new Error(`nothing to click: ${target} (failed: ${failed.join(', ')})`);
    el.focus();
    flushSync(() => el.click());
    await flush();
  };
  const key = async (name: string) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    flushSync(() => document.activeElement!.dispatchEvent(event));
    await flush();
  };
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    flushSync(() => el.dispatchEvent(new Event('input', { bubbles: true })));
  };
  const byText = (text: string) =>
    [...area.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
  // A render can come later on a busy machine: wait for what is expected, not for a number of ticks.
  const until = async <T,>(read: () => T) => {
    for (let i = 0; i < 40 && !read(); i++) await new Promise((r) => setTimeout(r, 5));
    return read();
  };
  const check = async (what: string, ok: () => unknown) => void ((await until(ok)) || failed.push(what));
  const open = (id: string) => list.find((t) => t.id === id);

  const trigger = $('[data-testid=tasks-open]');
  await check('count in the group', () => trigger.ariaLabel?.includes('24 tasks'));
  await click(() => trigger);
  await check('focus on the way back', () => document.activeElement === $('[data-testid=task-back]'));
  await check('says who waits', () => $('.tl-needs')?.textContent === '1 needs you');
  const scroll = $('.tl-list .tl-scroll');
  await check(
    'fits',
    () => scroll.scrollWidth <= scroll.clientWidth && scroll.scrollHeight > scroll.clientHeight,
  );

  // A task that could not be saved keeps its words.
  const add = $<HTMLInputElement>('.tl-list [data-testid=task-add]');
  add.focus();
  type(add, 'Plan the launch');
  api.answer('session.saveTask', refuse);
  await key('Enter');
  await check('add failure', () => add.value === 'Plan the launch' && $('.tl-list [role=alert]'));
  api.answer('session.saveTask', saveTask);
  await key('Enter');
  await check(
    'added',
    () => add.value === '' && list.at(-1)?.title === 'Plan the launch' && document.activeElement === add,
  );

  await click('[data-testid=task-row]');
  const detail = $('.tl-detail .tl-scroll');
  await check('detail fits', () => detail.scrollWidth <= detail.clientWidth && $('.tl-list').hidden);
  api.answer('session.saveTask', refuse);
  await click('[data-testid=task-tick]');
  await flush();
  await check('tick taken back', () => !$('.tl-item.done') && $('.tl-detail [role=alert]'));
  api.answer('session.saveTask', saveTask);
  await click(() => byText('Retry'));
  await check(
    'tick retried',
    () => $('.tl-item.done') && open('t0')?.criteria[0]?.met && !$('.tl-detail [role=alert]'),
  );

  // Escape leaves the field, not the task. Enter saves.
  await click(() => byText('two'));
  type($<HTMLTextAreaElement>('.tl-edit'), 'three');
  await key('Escape');
  await check('edit cancelled', () => byText('two') && document.activeElement === byText('two'));
  await click(() => byText('two'));
  type($<HTMLTextAreaElement>('.tl-edit'), 'three');
  await key('Enter');
  await check('edit saved', () => open('t0')?.criteria[1]?.text === 'three');

  await click('[aria-label="Remove three"]');
  await flush();
  await check('item removed', () => open('t0')?.criteria.length === 1 && toasts.at(-1)?.text === 'Removed');
  toasts.at(-1)?.undo?.();
  await flush();
  await check('item back', () => open('t0')?.criteria[1]?.text === 'three');

  await click(() => area.querySelectorAll<HTMLElement>('[data-testid=task-tick]')[1]);
  await click('[data-testid=task-finish]');
  await flush();
  const rows = () => [...area.querySelectorAll<HTMLElement>('[data-testid=task-row]')];
  await check(
    'finished',
    () => open('t0')?.completed && rows().length === 24 && $('.tl-list').hidden === false,
  );
  await check('finished fold', () => $('[data-testid=task-finished]')?.textContent === 'Finished 1');
  toasts.at(-1)?.undo?.();
  await flush();
  await check('finish undone', () => !open('t0')?.completed && rows().length === 25);

  // Asked for from a chat. A task removed on another device gives way to the list.
  flushSync(() => showTask({ repoId: 'repo', taskId: 't3' }));
  await flush();
  await check('shown from a chat', () => $('.tl-detail .tl-title')?.textContent?.trim().endsWith('3'));
  api.answer('session.archiveTask', ({ taskId, revision }) => {
    if (!(open(taskId!)?.revision === revision)) failed.push('current revision');
    archivedTasks.push(...list.filter((t) => t.id === taskId));
    list = list.filter((t) => t.id !== taskId);
    version++;
    api.emit('session.tasksChanged', snapshot());
    return null;
  });
  await click('[data-testid=task-more]');
  await key('Escape');
  await check(
    'Escape closes the menu first',
    () => !document.querySelector('[role=menu]') && $('.tl-detail'),
  );
  await click('[data-testid=task-more]');
  await click(() => document.querySelector<HTMLElement>('[data-testid=task-remove]'));
  await flush();
  await check('task removed', () => !open('t3') && toasts.at(-1)?.undo && !$('.tl-detail'));

  await click('[data-testid=task-row]');
  await key('Escape');
  await check('back on its row', () => document.activeElement === rows()[0]);
  await key('Escape');
  await check('back to the chats', () => !$('.tl') && document.activeElement === trigger);
  await click(() => trigger);
  await key('Escape');
  await check('back on Tasks', () => document.activeElement === trigger);
  document.body.dataset.tasks = failed.join(', ') || 'true';
  root.unmount();
  host.remove();
}
void checkTasks()
  .catch((error: Error) => (document.body.dataset.tasks = String(error.stack)))
  .then(checkAutomations)
  .then(checkQuickAppearance);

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
