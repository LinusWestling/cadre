import type { Automation, AutomationInput, AutomationProposal } from '@aieditor/shared';
import { useState } from 'react';
import { Modal, useNow } from '../../../design/index.ts';
import type { Origin } from '../../../design/motion.ts';
import { StatusNote } from '../../../design/StatusNote.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import { useAutomationProposal, useAutomations } from '../../../domains/automations/data.ts';
import { IssueGrant } from '../../../domains/automations/IssueGrant.tsx';
import { useConnectors } from '../../../domains/connectors/data.ts';
import { readyForProvider, setupReady } from '../../../domains/onboarding/logic.ts';
import { MODES } from '../../../domains/sessions/logic.ts';
import { useDefaultMode } from '../../../domains/settings/data.ts';
import { useApp } from '../../../state/app.tsx';
import { overlays } from '../../../state/overlays.ts';
import { YoloConfirm } from '../Modes.tsx';
import { AutomationEditor } from './AutomationEditor.tsx';
import {
  agentLabel,
  cadence,
  connectorChoices,
  displayTime,
  draftNextTime,
  issueSource,
  NOTIFICATIONS,
  sourceAvailable,
  sourceName,
  sources,
} from './model.ts';
import { Meta, SourceIcon, SourceMark } from './parts.tsx';
import './automations.css';

/** An agent's draft in the chat it came from. Only Create, here or in the editor, schedules anything. */
export function AutomationOffer({ sessionId }: { sessionId: string }) {
  const { proposal, answer, answering } = useAutomationProposal(sessionId);
  const [saved, setSaved] = useState<Automation>();
  const now = useNow(30_000, !!saved);
  if (proposal)
    return (
      <Offer
        key={proposal.id}
        proposal={proposal}
        answering={answering}
        onDismiss={() => void answer(proposal)}
        onSave={async (input) => {
          const result = await answer(proposal, input);
          if (result?.job) setSaved(result.job);
        }}
      />
    );
  if (!saved) return null;
  return (
    <StatusNote title={`${saved.name} is scheduled`} tone="ok">
      {cadence(saved.schedule)} · Next: {displayTime(saved.nextAt, now)}
    </StatusNote>
  );
}

function Offer({
  proposal,
  answering,
  onDismiss,
  onSave,
}: {
  proposal: AutomationProposal;
  answering: boolean;
  onDismiss: () => void;
  onSave: (input: AutomationInput) => Promise<void>;
}) {
  const { input } = proposal;
  const { source } = input;
  const { access, loaded, confirmed, error, retry, busy, setAccess } = useAutomations();
  const { connectors } = useConnectors();
  const { agents } = useAgents();
  const { repos, labelOf } = useApp();
  const [editor, setEditor] = useState<{ origin: Origin | null }>();
  const [yolo, setYolo] = useState<AutomationInput>();
  const now = useNow(30_000);
  const info = readyForProvider(agents?.filter(setupReady) ?? [], input.provider, input.backend);
  const defaultMode = useDefaultMode(info?.backend);
  const allowed = loaded ? sourceAvailable(source, access) : undefined;
  const blocked = answering || busy || !confirmed;
  const next = draftNextTime(input.schedule, now);
  // The editor asks when Yolo is picked there. A draft that arrives in Yolo was never asked about.
  const save = (edited: AutomationInput) => {
    if (edited.mode === 'yolo' && input.mode === 'yolo') setYolo(edited);
    else void onSave(edited);
  };
  const integrations = (name?: string) =>
    overlays.openIntegrations(name && connectors?.some((c) => c.name === name) ? name : undefined);
  return (
    <div className="auto-offer stack gap-3" data-testid="automation-offer">
      <div className="row gap-3">
        <SourceMark source={source} />
        <div className="stack grow min0">
          <b>{input.name}</b>
          <span className="sm t2">
            {cadence(input.schedule)}
            {next && ` · Next: ${displayTime(next, now)}`}
          </span>
        </div>
      </div>
      <p className="auto-offer-prompt m0">{input.prompt}</p>
      <div>
        <Meta icon="agent" label="Agent">
          {agentLabel(input)}
        </Meta>
        <Meta icon="shield" label="Approval mode">
          <span className={(input.mode ?? defaultMode) === 'yolo' ? 'bad-t' : undefined}>
            {input.mode ? MODES[input.mode].label : `Your default (${MODES[defaultMode].label})`}
          </span>
        </Meta>
        {source.kind !== 'none' && (
          <Meta icon={<SourceIcon source={source} />} label={issueSource(source) ? 'Issues' : 'Connection'}>
            {issueSource(source) ? `${sources[source.kind].label} · ${source.project}` : sourceName(source)}
          </Meta>
        )}
        <Meta icon="bell" label="Notify">
          {NOTIFICATIONS[input.notify]}
        </Meta>
        {allowed === false &&
          (issueSource(source) ? (
            <Meta icon="link" label="Issue reads for all automations">
              <IssueGrant service={source.kind} granted={false} disabled={blocked} setAccess={setAccess} />
            </Meta>
          ) : (
            <div className="auto-access">
              Access off
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => integrations(source.kind === 'mcp' ? source.name : undefined)}
              >
                Manage access
              </button>
            </div>
          ))}
      </div>
      <div className="row wrap gap-2">
        <span className="sp" />
        <button type="button" className="btn sm" disabled={answering} onClick={onDismiss}>
          Dismiss
        </button>
        <button
          type="button"
          className="btn sm"
          disabled={answering}
          onClick={(event) =>
            setEditor({ origin: event.detail ? event.currentTarget.getBoundingClientRect() : null })
          }
        >
          Edit
        </button>
        <button
          type="button"
          className="btn sm pri"
          disabled={blocked || !allowed}
          aria-busy={answering}
          onClick={() => save(input)}
        >
          {answering ? 'Saving…' : 'Create'}
        </button>
      </div>
      {editor && (
        <Modal
          bare
          title="Edit automation"
          origin={editor.origin}
          width={960}
          className="auto-dialog"
          onClose={() => setEditor(undefined)}
        >
          <div className="automations">
            <div className="auto-wrap">
              <AutomationEditor
                agents={agents}
                existing={undefined}
                startingDraft={input}
                repos={repos.filter((r) => !r.hidden).map((r) => ({ id: r.id, label: labelOf(r) }))}
                connectors={connectorChoices(connectors, access)}
                installed={connectors}
                access={loaded ? access : undefined}
                accessError={error}
                onRetry={retry}
                onAccess={setAccess}
                busy={blocked}
                saving={answering}
                onCancel={() => setEditor(undefined)}
                onIntegrations={integrations}
                onSave={save}
              />
            </div>
          </div>
        </Modal>
      )}
      {yolo && (
        <YoloConfirm
          automation
          title={yolo.name}
          provider={yolo.provider}
          native={
            readyForProvider(agents?.filter(setupReady) ?? [], yolo.provider, yolo.backend)?.modes.find(
              (row) => row.mode === 'yolo',
            )?.native
          }
          onCancel={() => setYolo(undefined)}
          onConfirm={() => {
            setYolo(undefined);
            void onSave(yolo);
          }}
        />
      )}
    </div>
  );
}
