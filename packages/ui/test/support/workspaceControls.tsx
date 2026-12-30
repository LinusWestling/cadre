import type { ApiClient } from '../../src/api/client.ts';
import { ApiContext } from '../../src/api/context.ts';
import { useAutomations } from '../../src/domains/automations/data.ts';
import { IssueAccess } from '../../src/features/settings/IssueAccess.tsx';
import { AutomationEditor } from '../../src/tabs/agent/automations/AutomationEditor.tsx';
import { automationDraft } from '../../src/tabs/agent/automations/model.ts';
import { FakeApi, flush } from './fakeApi.ts';

import '../../src/design/tokens.css';
import '../../src/design/components.css';
import '../../src/design/app.css';
import '../../src/tabs/plan/board.css';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Filter } from '../../src/domains/plan/Fields.tsx';

function Fixture() {
  const [tag, setTag] = useState('');
  return (
    <Filter value={tag} items={[{ tags: ['one'] }, { tags: ['One', 'two'] }]} onChange={setTag}>
      Search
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
document.body.dataset.filter = String(
  counts.join('|') === 'All tags2|#One2|#two1' &&
    trigger.textContent === '#One' &&
    selected &&
    options.hidden &&
    document.activeElement === trigger,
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
const snapshot = () => ({ jobs: [], runs: [], access: { github, sentry: false, mcp: [] } });
api.answer('automations.list', snapshot);
api.answer('automations.access', (params) => {
  if (params.service !== 'github') throw Error('Unexpected permission');
  github = params.enabled;
  api.emit('automations.changed', snapshot());
  return null;
});
api.answer('automations.save', ({ input }) => ({ ...input, id: 'test', revision: 1, nextAt: 1 }));
function Editor() {
  const { access, loading, error, retry, busy, save } = useAutomations();
  return (
    <AutomationEditor
      startingDraft={automationDraft('repo', {
        name: 'Issues',
        prompt: 'Triage',
        source: { kind: 'github', project: 'acme/shop' },
      })}
      existing={undefined}
      repos={[{ id: 'repo', label: 'Shop' }]}
      connectors={[]}
      access={loading ? undefined : access}
      accessError={error}
      onRetry={retry}
      busy={busy}
      saving={false}
      onCancel={() => {}}
      onIntegrations={() => {}}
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
  render(false);
  await flush();
  const blocked = submit().disabled;
  render(true);
  flushSync(() => toggle().click());
  await flush();
  render(false);
  const enabled =
    !submit().disabled &&
    toggle().getAttribute('aria-checked') === 'true' &&
    !area.textContent?.includes('Access off');
  flushSync(() => submit().click());
  await flush();
  flushSync(() => toggle().click());
  await flush();
  const revoked = submit().disabled;
  render(true);
  document.body.dataset.access = String(
    blocked &&
      enabled &&
      api.callsOf('automations.save') === 1 &&
      revoked &&
      toggle().getAttribute('aria-checked') === 'false',
  );
  root.unmount();
}
void checkAccess();
