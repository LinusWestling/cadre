import {
  type Automation,
  type AutomationInput,
  type AutomationProposal,
  automationInput,
  cadence,
} from '@aieditor/shared';
import { type RefObject, useRef, useState } from 'react';
import { Icon, Modal, useNow } from '../../../design/index.ts';
import type { Origin } from '../../../design/motion.ts';
import { StatusNote } from '../../../design/StatusNote.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import {
  useAutomationProposal,
  useAutomations,
  useCreateProposal,
} from '../../../domains/automations/data.ts';
import { IntegrationMark } from '../../../domains/connectors/IntegrationMark.tsx';
import { toolNeeds, toolOf } from '../../../domains/connectors/tools.ts';
import { readyForProvider, setupReady } from '../../../domains/onboarding/logic.ts';
import { MODES } from '../../../domains/sessions/logic.ts';
import { useDefaultMode } from '../../../domains/settings/data.ts';
import { useApp } from '../../../state/app.tsx';
import { YoloConfirm } from '../Modes.tsx';
import {
  agentLabel,
  type Draft,
  displayTime,
  draftNextTime,
  draftOf,
  inputOf,
  sameFields,
  untilTime,
} from './model.ts';
import { Opening } from './Opening.tsx';
import { PromptBox } from './PromptBox.tsx';
import { NotSaved } from './parts.tsx';
import { SceneLayer } from './Scene.tsx';
import { markOpeningSeen, openingSeen } from './unsaved.ts';
import { useHorizon } from './useHorizon.ts';
import { useToolSetup } from './useToolSetup.tsx';
import { When } from './When.tsx';
import './automations.css';

/** An agent's draft in the chat it came from. Only the user's Create schedules anything. */
export function AutomationOffer({ sessionId }: { sessionId: string }) {
  const { proposal, dismiss, dismissing } = useAutomationProposal(sessionId);
  /** Stays on screen whatever the agent does: being edited or created, or playing its opening. */
  const [held, setHeld] = useState<AutomationProposal>();
  const [saved, setSaved] = useState<Automation>();
  const now = useNow(30_000);
  const shown = held ?? proposal;
  if (shown)
    return (
      <Offer
        key={shown.id}
        proposal={shown}
        now={now}
        dismissing={dismissing}
        onDismiss={() => {
          setHeld(undefined);
          // The agent may have replaced it while the user was editing.
          if (proposal?.id === shown.id) void dismiss(shown);
        }}
        onHold={(hold) => setHeld(hold ? shown : undefined)}
        onDone={(job) => {
          setSaved(job);
          setHeld(undefined);
        }}
      />
    );
  if (!saved) return null;
  return (
    <StatusNote title={`${saved.name} is scheduled`} tone="ok">
      {displayTime(saved.nextAt, now)}, {untilTime(saved.nextAt, now)}
    </StatusNote>
  );
}

function Offer({
  proposal,
  now,
  dismissing,
  onDismiss,
  onHold,
  onDone,
}: {
  proposal: AutomationProposal;
  now: number;
  dismissing: boolean;
  onDismiss: () => void;
  onHold: (hold: boolean) => void;
  onDone: (job: Automation) => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(proposal.input));
  const [editor, setEditor] = useState<{ origin: Origin | null }>();
  const [yolo, setYolo] = useState<AutomationInput>();
  const [opening, setOpening] = useState<Automation>();
  const { save, busy, error } = useCreateProposal();
  const { jobs, loaded } = useAutomations();
  const { agents } = useAgents();
  const { repos, labelOf, toast } = useApp();
  const tools = useToolSetup();
  const card = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLParagraphElement>(null);

  const info = readyForProvider(agents?.filter(setupReady) ?? [], draft.provider, draft.backend);
  const defaultMode = useDefaultMode(info?.backend);
  const next = draftNextTime(draft.schedule, now);
  const needs = toolNeeds(draft.integration, tools.connectors);
  const repoOptions = repos.filter((r) => !r.hidden).map((r) => ({ id: r.id, label: labelOf(r) }));
  const repoName = repoOptions.find((r) => r.id === draft.repoId)?.label ?? '';
  const change = (nextDraft: (draft: Draft) => Draft) => setDraft(nextDraft);

  const edited = !sameFields(draft, proposal.input);
  const write = async (input: AutomationInput) => {
    const isFirst = loaded && !jobs.length && !openingSeen();
    setEditor(undefined);
    onHold(true);
    const ok = await save(
      (job) => {
        if (!isFirst) return onDone(job);
        markOpeningSeen();
        setOpening(job);
      },
      proposal,
      input,
    );
    if (!ok) onHold(edited);
  };
  const create = () => {
    const ready = tools.prepare(draft.integration, (name) =>
      setDraft((d) => ({ ...d, integration: name, auto: false })),
    );
    if (!ready) return;
    const input = automationInput.safeParse(inputOf(draft));
    if (!input.success) return toast(input.error.issues[0]?.message ?? 'Check the fields.', 'error');
    // Picking Yolo in the editor asks. A draft that arrived in Yolo was never asked about.
    if (input.data.mode === 'yolo' && proposal.input.mode === 'yolo') setYolo(input.data);
    else void write(input.data);
  };

  return (
    <div className="auto-scene auto-offer" ref={card} data-testid="automation-offer">
      <div ref={body} className="auto-offer-body" inert={!!opening}>
        <div className="row gap-3">
          <IntegrationMark name={draft.integration} connectors={tools.connectors} />
          <div className="grow">
            <b>{inputOf(draft).name}</b>
            <div className="sm t2">
              {cadence(draft.schedule)}
              {next && ` · ${untilTime(next, now)}`}
            </div>
          </div>
        </div>
        <p ref={prompt} className="auto-offer-prompt">
          {draft.prompt}
        </p>
        <div className="auto-facts">
          {draft.integration && (
            <span className={needs ? 'warn-t' : undefined}>
              <IntegrationMark name={draft.integration} connectors={tools.connectors} size="s" />
              {toolOf(draft.integration, tools.connectors).label}
              {needs && ` · ${needs}`}
            </span>
          )}
          <span>
            <Icon name="agent" size="s" />
            {agentLabel(draft)}
          </span>
          <span className={(draft.mode ?? defaultMode) === 'yolo' ? 'bad-t' : undefined}>
            <Icon name="shield" size="s" />
            {draft.mode ? MODES[draft.mode].label : `${MODES[defaultMode].label} (default)`}
          </span>
          <span>
            <Icon name="read" size="s" />
            {repoName}
          </span>
        </div>
        {error && !busy && (
          <NotSaved reason={error} onRetry={create}>
            Not created. The draft is still here.
          </NotSaved>
        )}
        <div className="row wrap gap-2">
          <span className="sp" />
          <button type="button" className="btn ghost sm" disabled={busy || dismissing} onClick={onDismiss}>
            Dismiss
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={busy || dismissing}
            onClick={(e) => {
              onHold(true);
              setEditor({ origin: e.detail ? e.currentTarget.getBoundingClientRect() : null });
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn sm pri"
            disabled={busy || dismissing || !tools.connectors}
            aria-busy={busy}
            onClick={create}
          >
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      </div>
      <SceneLayer ref={layer}>
        {opening && (
          <SmallOpening
            job={opening}
            repo={repoName}
            connectors={tools.connectors}
            card={card}
            layer={layer}
            editor={body}
            box={prompt}
            onDone={() => onDone(opening)}
          />
        )}
      </SceneLayer>
      {editor && (
        <Modal
          title="Edit automation"
          origin={editor.origin}
          width={720}
          closeButton
          onClose={() => {
            setEditor(undefined);
            onHold(edited);
          }}
        >
          <form
            className="auto-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <input
              className="auto-name"
              aria-label="Name"
              placeholder="Name"
              maxLength={100}
              value={draft.name}
              onChange={(e) => {
                const name = e.currentTarget.value;
                change((d) => ({ ...d, name }));
              }}
            />
            <PromptBox
              draft={draft}
              agents={agents ?? null}
              repos={repoOptions}
              tools={tools}
              onChange={change}
            />
            <div className="auto-when">
              <When schedule={draft.schedule} onChange={(schedule) => change((d) => ({ ...d, schedule }))} />
              <button type="submit" className="btn pri auto-create" disabled={busy || !tools.connectors}>
                Create
              </button>
            </div>
            {edited && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setDraft(draftOf(proposal.input))}
              >
                Undo changes
              </button>
            )}
          </form>
        </Modal>
      )}
      {tools.dialog}
      {yolo && (
        <YoloConfirm
          automation
          title={yolo.name}
          provider={yolo.provider}
          native={info?.modes.find((row) => row.mode === 'yolo')?.native}
          onCancel={() => setYolo(undefined)}
          onConfirm={() => {
            setYolo(undefined);
            void write(yolo);
          }}
        />
      )}
    </div>
  );
}

/** The horizon exists only while it plays, so an ordinary draft costs no canvas. */
function SmallOpening({
  job,
  card,
  layer,
  ...opening
}: Omit<Parameters<typeof Opening>[0], 'horizon' | 'small'> & {
  card: RefObject<HTMLDivElement | null>;
  layer: RefObject<HTMLDivElement | null>;
}) {
  const horizon = useHorizon(card, layer, { next: job.nextAt, base: 0.5, rise: 0, small: true });
  return horizon ? <Opening {...opening} job={job} horizon={horizon} small /> : null;
}
