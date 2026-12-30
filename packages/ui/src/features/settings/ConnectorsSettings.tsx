import type { Connector } from '@aieditor/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { IconButton, SwitchFailed, Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty, SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { CheckResult, ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import { type CheckState, useConnectorChecks, useConnectors } from '../../domains/connectors/data.ts';
import {
  checkSummary,
  connectorDetail,
  connectorKind,
  draftOf,
  EMPTY_DRAFT,
} from '../../domains/connectors/logic.ts';
import { IssueAccess } from './IssueAccess.tsx';

function State({ on, check }: { on: boolean; check?: CheckState }) {
  if (check === 'testing')
    return (
      <span className="cn-state" role="status">
        <Dot tone="run" />
        Testing…
      </span>
    );
  if (!check)
    return (
      <span className="cn-state">
        <Dot tone="idle" />
        {on ? 'Not tested yet' : 'Off'}
      </span>
    );
  return (
    <span className={`cn-state${check.ok ? '' : ' bad'}`} role="status" data-testid="connector-state">
      <Dot tone={check.ok ? 'ok' : 'warn'} />
      {check.ok ? checkSummary(check) : 'Not working'}
    </span>
  );
}

/** The on/off switch of a connector and what stands next to it, where a failed save is said. */
function ConnectorSwitch({
  c,
  save,
  saveAutomation,
  children,
}: {
  c: Connector;
  saveAutomation: (on: boolean) => Promise<unknown>;
  save: (on: boolean) => Promise<unknown>;
  children: ReactNode;
}) {
  const { on, flip, failed } = useSavedSwitch(`connector:${c.name}`, c.enabled, save);
  const automation = useSavedSwitch('auto:' + c.name, !!c.automation, saveAutomation);
  return (
    <>
      <div className="cn-row-main">
        {children}
        <SwitchFailed failed={failed} />
        <SwitchFailed failed={automation.failed} />
      </div>
      <span className="stack gap-1 xs">
        Chats
        <Toggle on={on} onChange={flip} label={`Use ${c.name} in new sessions`} size="s" />
      </span>
      <span className="stack gap-1 xs">
        Automations
        <Toggle
          on={automation.on}
          onChange={automation.flip}
          label={`Use ${c.name} for automation drafts`}
          size="s"
        />
      </span>
    </>
  );
}

/** Settings → Integrations manages issue polling and per-connection MCP grants. */
export function ConnectorsSettings() {
  const { connectors, error, save, saving, setEnabled, remove, removing } = useConnectors();
  const { checks, test, testDraft, forget } = useConnectorChecks();
  const [form, setForm] = useState<Connector | 'new' | null>(null);
  const [removal, setRemoval] = useState<Connector | null>(null);
  const editing = form && form !== 'new' ? form : undefined;
  const add = (
    <button type="button" className="btn sm pri" onClick={() => setForm('new')} data-testid="connector-add">
      <Icon name="plus" size="s" />
      Add connector
    </button>
  );

  // Opening the page answers "does it work?" for each connector that is on, once per app run.
  useEffect(() => {
    for (const c of connectors ?? []) if (c.enabled && !(c.name in checks)) void test(c.name);
  }, [connectors, test, checks]);

  return (
    <>
      <div className="stack" data-testid="connectors">
        <IssueAccess />
        <SettingsGroup title="MCP connections">
          {error && <div className="settings-block warn-t sm">{error.message}</div>}
          {!connectors && !error && <div className="settings-block t3 sm">Loading connectors…</div>}
          {connectors && !connectors.length && (
            <Empty title="No connectors yet" action={add} testId="connectors-empty">
              Add a service to make its tools available to your agents.
            </Empty>
          )}
          {connectors?.map((c) => {
            const check = checks[c.name];
            return (
              <div key={c.name} className="settings-row" data-testid="connector-row">
                <ConnectorSwitch
                  c={c}
                  saveAutomation={(on) => setEnabled(c.name, on, true)}
                  save={(on) => setEnabled(c.name, on)}
                >
                  <b className="sm">{c.name}</b>
                  <span className="t3 xs ell" title={connectorDetail(c)}>
                    {connectorKind(c)} · <span className="mono">{connectorDetail(c)}</span>
                  </span>
                  <State on={c.enabled} check={check} />
                  {check && check !== 'testing' && !check.ok && <CheckResult check={check} />}
                </ConnectorSwitch>
                <button
                  type="button"
                  className="btn sm"
                  disabled={check === 'testing'}
                  onClick={() => void test(c.name)}
                  data-testid="connector-row-test"
                >
                  Test
                </button>
                <IconButton icon="edit" label={`Edit ${c.name}`} ghost size="s" onClick={() => setForm(c)} />
                <IconButton
                  icon="trash"
                  label={`Remove ${c.name}`}
                  ghost
                  size="s"
                  onClick={() => setRemoval(c)}
                />
              </div>
            );
          })}
          {!!connectors?.length && <div className="settings-block">{add}</div>}
        </SettingsGroup>
        <SettingsGroup title="Setup">
          <div className="settings-row">
            <span className="stack grow">
              <b>Add a connector</b>
              <span className="t3 xs">
                Paste the MCP setup, enter it manually or ask an agent to add it in chat.
              </span>
            </span>
          </div>
          <div className="settings-row">
            <span className="stack grow">
              <b>Test the connection</b>
              <span className="t3 xs">Enter credentials if required and run the test.</span>
            </span>
          </div>
          <div className="settings-row">
            <span className="stack grow">
              <b>Start a session</b>
              <span className="t3 xs">Running agents receive changes the next time they restart.</span>
            </span>
          </div>
        </SettingsGroup>
      </div>
      {form && (
        <ConnectorForm
          draft={editing ? draftOf(editing) : EMPTY_DRAFT}
          editing={editing?.name}
          taken={(connectors ?? []).filter((c) => c.name !== editing?.name).map((c) => c.name)}
          busy={saving}
          onClose={() => setForm(null)}
          onTest={(d) => testDraft(d, editing?.name)}
          onSave={async (d) => {
            if (!(await save(d, editing?.name))) return;
            setForm(null);
            // The saved connector is tested at once, so its row says whether it works.
            if (editing) forget(editing.name);
            void test(d.name.trim());
          }}
        />
      )}
      {removal && (
        <ConfirmModal
          title={`Remove ${removal.name}?`}
          body="New sessions will no longer get this server, and its saved values are deleted from this computer."
          glyph="trash"
          glyphTone="bad"
          confirmLabel="Remove"
          danger
          busy={removing}
          onCancel={() => setRemoval(null)}
          onConfirm={async () => {
            await remove(removal.name);
            forget(removal.name);
            setRemoval(null);
          }}
          testId="connector-remove"
        />
      )}
    </>
  );
}
