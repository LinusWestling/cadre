import {
  type AgentBackendInfo,
  APP_NAME,
  type ApprovalMode,
  type SessionSummary,
  type TerminalInfo,
} from '@aieditor/shared';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useEvent } from '../../../api/hooks.ts';
import { IconButton } from '../../../design/controls.tsx';
import { Dot } from '../../../design/Dot.tsx';
import { usePref } from '../../../design/hooks/usePref.ts';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { Pane } from '../../../design/Pane.tsx';
import { useModels } from '../../../domains/agents/data.ts';
import { ModelControl } from '../../../domains/agents/ModelControl.tsx';
import { type DraftPreset, rememberMode } from '../../../domains/agents/picks.ts';
import { ConnectorOffer } from '../../../domains/connectors/ConnectorOffer.tsx';
import { NativeAsk } from '../../../domains/sessions/components/NativeAttention.tsx';
import { PendingSends } from '../../../domains/sessions/components/PendingSends.tsx';
import { QuestionCard } from '../../../domains/sessions/components/QuestionCard.tsx';
import { SessionLimits } from '../../../domains/sessions/components/SessionLimits.tsx';
import { TaskEditor } from '../../../domains/sessions/components/TaskEditor.tsx';
import { TaskOffer } from '../../../domains/sessions/components/TaskOffer.tsx';
import { sessionControlLock } from '../../../domains/sessions/composer.ts';
import {
  useAttention,
  usePermissions,
  useSend,
  useSessionActions,
  useTranscript,
} from '../../../domains/sessions/data.ts';
import { agentParts } from '../../../domains/sessions/list.ts';
import {
  failedPrompt,
  isBusy,
  isQuestionRequest,
  stateDot,
  toolCalls,
  worktreeLabel,
} from '../../../domains/sessions/logic.ts';
import { useStopping } from '../../../domains/sessions/stopping.ts';
import { canTrack } from '../../../domains/sessions/task.ts';
import { useMarkSessionOpened } from '../../../domains/sessions/visits.ts';
import { XtermView } from '../../../domains/terminal/XtermView.tsx';
import { UsageStrip } from '../../../domains/usage/UsageStrip.tsx';
import { useUsageInspector } from '../../../domains/usage/useUsageInspector.ts';
import { useApp } from '../../../state/app.tsx';
import { AutomationOffer } from '../automations/AutomationOffer.tsx';
import { Composer, type ComposerHandle, type ComposerImage } from '../Composer.tsx';
import { useDraftSends } from '../draftSends.ts';
import { FinishBar, useFinishBar } from '../FinishBar.tsx';
import { YoloConfirm } from '../Modes.tsx';
import { RelaunchNotice } from '../RelaunchNotice.tsx';
import { ActivityRail } from './ActivityRail.tsx';
import './native.css';
import { SessionBranch } from '../SessionBranch.tsx';

/**
 * Claude native mode (ag-native, ag-native-perm, ag-native-hide; D22). The real `claude` runs in
 * a PTY on the left; the rail on the right is a read-only structured view built from its hooks
 * and transcript. Approving here answers Claude's own pending prompt through the hook reply, never
 * with keystrokes (ARCHITECTURE §4.3 rule 8). A device client gets the rail only: no raw terminal (D15).
 */
export function NativeSessionView({
  s,
  sessions,
  modeControl,
  info,
  headerExtra,
  taskView,
  onSelect,
  onStartNew,
}: {
  s: SessionSummary;
  /** The repo's sessions (for sub-agents). */
  sessions: SessionSummary[];
  /** W2's mode pill + picker; a static pill when absent. */
  modeControl?: ReactNode;
  /** The Chat toggle (W3). */
  headerExtra?: ReactNode;
  taskView: Parameters<typeof useUsageInspector>[0];
  /** agents.list entry for claude-native (the composer's agent pill). */
  info?: AgentBackendInfo | undefined;
  onSelect?: (sessionId: string) => void;
  onStartNew: (preset: DraftPreset) => void;
}) {
  const { api, conn, setTab } = useApp();
  const usage = useUsageInspector(taskView);
  const [tracking, setTracking] = useState(false);
  const desktop = api.role === 'desktop';
  const [hidden, setHidden] = usePref(HIDE_KEY, false, (raw) => raw === '1' || raw === 'true');
  const { items, loaded } = useTranscript(s.id);
  useMarkSessionOpened(s.id, s.inactiveAt);
  const actions = useSessionActions(s.id);
  const sends = useSend(s.id);
  const draftSends = useDraftSends(s.id, sends);
  const { finish, worktrees } = useFinishBar(s, sessions, items, loaded && !sends.pending.length);
  const controlLock = sessionControlLock(s);
  const attention = useAttention(s.id);
  const composer = useRef<ComposerHandle>(null);
  const [yoloAsk, setYoloAsk] = useState(false);
  const termHost = useRef<HTMLDivElement>(null);
  const focusTerminal = () =>
    termHost.current?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')?.focus();
  // Optimistic, like the chat view: the message shows at once above the composer and is confirmed by the
  // item the daemon appends; a send that does not go out comes back into the box and stays here with Retry.
  const send = (text: string, images?: ComposerImage[]) => draftSends.send(text, images);
  const { stopping, stop } = useStopping(s.id, isBusy(s.state), actions.cancel);
  const setMode = async (m: ApprovalMode, confirmYolo = false) => {
    if (m === 'yolo' && !confirmYolo) return setYoloAsk(true);
    if (await actions.setMode(m, { confirmYolo })) rememberMode(s.provider, m);
  };
  const children = useMemo(() => sessions.filter((x) => x.parentId === s.id), [sessions, s.id]);
  const perms = usePermissions(
    useMemo(() => new Set([s.id, ...children.map((c) => c.id)]), [s.id, children]),
  );
  const terminal = useSessionTerminal(desktop ? s : null);

  const tools = useMemo(() => toolCalls(items), [items]);
  const failed = useMemo(() => failedPrompt(items), [items]);
  const sideAnswer = items.findLast(
    (it) => it.kind === 'user' || (it.kind === 'system' && it.code === 'claude-side-answer'),
  );
  const [dismissed, setDismissed] = useState<string | null>(null);

  const where = s.worktreePath ? worktreeLabel(s.worktreePath) : '';
  const models = useModels(info);
  const model = s.model
    ? agentParts({ provider: s.provider, model: s.model }, models ?? undefined).model
    : 'default model';
  const meta = ['native', model, where].filter(Boolean).join(' · ');

  return (
    <>
      <Pane className="grow native-main" data-testid="native-session">
        <div className="ph">
          <Avatar provider="claude" />
          <span className="ttl ell">{s.title}</span>
          <span className="t3 sm ell">{meta}</span>
          <span className="sp" />
          {headerExtra}
          <SessionBranch s={s} worktrees={worktrees} />
          {modeControl}
          {desktop && (
            <IconButton
              icon="panel"
              label={hidden ? 'Show activity' : 'Hide activity'}
              size="s"
              ghost
              aria-pressed={!hidden}
              data-testid="native-toggle-rail"
              onClick={() => setHidden(!hidden)}
            />
          )}
        </div>
        {failed && failed.id !== dismissed && (
          <div className="banner warn native-notice" role="alert" data-testid="native-notice">
            <Icon name="warn" size="s" />
            <span className="ell native-notice-txt">{failed.text}</span>
            {failed.prompt !== undefined && (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setDismissed(failed.id);
                  void actions.prompt(failed.prompt as string);
                }}
              >
                <Icon name="send" size="s" />
                Send again
              </button>
            )}
            <IconButton icon="x" label="Dismiss" size="s" ghost onClick={() => setDismissed(failed.id)} />
          </div>
        )}
        <NativeAsk
          attention={attention}
          onTerminal={focusTerminal}
          onCancelQueued={stop}
          afterChoose={focusTerminal}
        />
        {/* Claude's AskUserQuestion: answered here, delivered through the hook (the terminal dialog stays live too). */}
        {perms.filter(isQuestionRequest).map((p, i) => (
          <div key={p.id} className="native-question">
            <QuestionCard req={p} keys={i === 0} />
          </div>
        ))}
        <SessionLimits sessionId={s.id} />
        <div className="fill native-term" ref={termHost}>
          {!desktop ? (
            <Empty>
              <Icon name="monitor" />
              <span>Claude Code runs in a terminal on your desktop. Approvals and activity are below.</span>
            </Empty>
          ) : terminal ? (
            <XtermView key={terminal.id} terminalId={terminal.id} autoFocus alwaysDark />
          ) : (
            <TermPlaceholder s={s} connected={conn === 'open'} />
          )}
        </div>
        {sideAnswer?.kind === 'system' && (
          <details className="tc">
            <summary>Side answer</summary>
            <div className="out ag-wrap ag-out-x">{sideAnswer.text}</div>
          </details>
        )}
        <div className="native-usage">
          <UsageStrip
            result={finish}
            changes={(showChecks) => finish && <FinishBar bar={finish} showChecks={showChecks} />}
            session={s}
            inspector={usage}
            items={items}
            perms={perms}
            onSelect={onSelect}
          />
        </div>
        <RelaunchNotice s={s} />
        <div className="native-sends">
          <PendingSends
            pending={sends.pending}
            failed={sends.failed}
            onRetry={draftSends.retry}
            draftOf={draftSends.draftOf}
            onDismiss={sends.dismiss}
          />
        </div>
        {desktop && <ConnectorOffer sessionId={s.id} />}
        {desktop && <AutomationOffer sessionId={s.id} />}
        {canTrack(s) && <TaskOffer session={s} task={s.task} />}
        {tracking && (
          <TaskEditor
            session={s}
            task={s.task}
            onClose={(saved) => {
              setTracking(false);
              if (saved) taskView.setExpanded(true);
            }}
          />
        )}
        <Composer
          task={s.task}
          onTask={canTrack(s) ? () => (s.task ? taskView.setExpanded(true) : setTracking(true)) : undefined}
          ref={composer}
          draftKey={s.id}
          placeholder={
            s.state === 'login-needed'
              ? 'Sent once you have logged in…'
              : 'Message Claude… /btw for a side question'
          }
          mode={s.mode}
          info={info}
          provider="claude"
          working={isBusy(s.state)}
          stopping={stopping}
          disabled={!!controlLock}
          controlsLocked={controlLock}
          picker={<ModelControl s={s} info={info} lockedReason={controlLock} onStartNew={onStartNew} />}
          attach
          onSend={send}
          onStop={stop}
          onMode={(m) => void setMode(m)}
        />
        {yoloAsk && (
          <YoloConfirm
            title={s.title}
            provider="claude"
            native={info?.modes.find((m) => m.mode === 'yolo')?.native}
            onCancel={() => setYoloAsk(false)}
            onConfirm={() => {
              setYoloAsk(false);
              void setMode('yolo', true);
            }}
          />
        )}
      </Pane>
      <div ref={usage.overlayHost} className="usage-overlay-host" />
      {hidden && desktop ? (
        <Pane
          as="button"
          type="button"
          className="irail native-irail"
          title="Show activity"
          data-testid="native-irail"
          onClick={() => setHidden(false)}
        >
          {perms.length > 0 ? (
            <>
              <Dot tone="wait" />
              <span className="t3 xs native-vert">
                {perms.length} approval{perms.length === 1 ? '' : 's'}
              </span>
            </>
          ) : (
            <>
              <span className={`dot ${stateDot(s.state)}`} />
              <span className="t3 xs native-vert">activity</span>
            </>
          )}
        </Pane>
      ) : (
        <ActivityRail
          s={s}
          tools={tools}
          perms={perms}
          subs={children}
          wide={!desktop}
          onSelect={onSelect}
          onReview={() => setTab('review')}
        />
      )}
    </>
  );
}

const HIDE_KEY = `${APP_NAME}.native.hideRail`;

function TermPlaceholder({ s, connected }: { s: SessionSummary; connected: boolean }) {
  const actions = useSessionActions(s.id);
  const ended = s.state === 'error' || s.state === 'stopped' || s.state === 'done';
  if (!connected) return <Empty>Reconnecting…</Empty>;
  if (s.state === 'login-needed') return <Empty>Claude Code needs you to log in.</Empty>;
  if (!ended) return <Empty>Starting Claude Code…</Empty>;
  return (
    <Empty
      action={
        <button type="button" className="btn sm" onClick={() => void actions.retry()}>
          <Icon name="refresh" size="s" />
          Start again
        </button>
      }
    >
      <span>Claude Code is not running{s.statusLine ? ` · ${s.statusLine}` : ''}.</span>
    </Empty>
  );
}

/* ---------------- data ---------------- */

/** The PTY of this session; a restart (mode switch, Start again) opens a new one. */
function useSessionTerminal(s: SessionSummary | null): TerminalInfo | null {
  const { api, conn } = useApp();
  const [term, setTerm] = useState<TerminalInfo | null>(null);
  const id = s?.id;
  const repoId = s?.repoId;
  // Refetch when the state changes too: a restart reuses no terminal id.
  const state = s?.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is the refetch trigger
  useEffect(() => {
    if (!id || !repoId || conn !== 'open') {
      setTerm(null);
      return;
    }
    let live = true;
    api.call('terminal.list', { repoId }).then(
      (l) => {
        if (!live) return;
        const mine = l.filter((t) => t.sessionId === id);
        setTerm((cur) => mine.find((t) => t.id === cur?.id) ?? mine.at(-1) ?? null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, conn, id, repoId, state]);
  useEvent('terminal.opened', (t) => {
    if (id && t.sessionId === id) setTerm(t);
  });
  return term;
}
