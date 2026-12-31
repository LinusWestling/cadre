import {
  type ApprovalMode,
  type BoardTask,
  PROVIDERS,
  type RecentRepo,
  type RepoInfo,
  type SessionSummary,
  type TaskBoard,
} from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ConfirmModal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { useAgentList } from '../../domains/agents/data.ts';
import { backendReady } from '../../domains/agents/providerStatus.ts';
import { useWorktrees } from '../../domains/git/worktrees.ts';
import { useSessionActions, useTranscript } from '../../domains/sessions/data.ts';
import { MODES, resolveDraftMode } from '../../domains/sessions/logic.ts';
import { useNewSessionDefaults } from '../../domains/sessions/newSession.ts';
import { canTrack, taskRepo } from '../../domains/sessions/task.ts';
import { useDefaultMode } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { selectSession } from '../../state/reviewLink.ts';
import { TextArea } from '../TextArea.tsx';
import { openingPrompt } from './board.ts';

type Props = {
  board: TaskBoard;
  task: BoardTask;
  repo: RepoInfo | RecentRepo;
  sessions: SessionSummary[];
  locked: boolean;
  close: () => void;
};

export function BoardChat({ board, task, repo, sessions, locked, close }: Props) {
  const { api, setTab } = useApp();
  const [starting, start] = useState(false);
  const [choice, choose] = useState('');
  const [replace, confirm] = useState<{ session: SessionSummary; previousId: string; revision: number }>();
  const [created, show] = useState<{ id: string; send: string }>();
  const parents = sessions.filter((s) => canTrack(s) && taskRepo(s) === board.repoId);
  const linked = parents.filter((s) => task.sessionIds.includes(s.id));
  const existing = parents.find((s) => s.id === choice);
  const open = (id: string) => {
    close();
    setTab('agent');
    selectSession(id);
  };
  const [link, busy] = useAction(
    async (s: SessionSummary, previousId: string | null = null, revision: number = task.revision) => {
      await api.call('session.bindTask', {
        sessionId: s.id,
        taskId: task.id,
        repoId: board.repoId,
        revision,
        previousId,
      });
      choose('');
      confirm(undefined);
    },
  );
  return (
    <div className="stack gap-2">
      <strong>Linked chats</strong>
      {linked.map((s) => (
        <div key={s.id} className="row wrap">
          <span className="grow">
            {s.title} ·{' '}
            {s.archived ? 'Archived' : board.bindings[s.id] === task.id ? s.state : 'Previously linked'}
          </span>
          {!s.archived && (
            <button type="button" className="btn sm" disabled={locked} onClick={() => open(s.id)}>
              Open chat
            </button>
          )}
        </div>
      ))}
      {created ? (
        <Delivery id={created.id} send={created.send} open={open} />
      ) : !task.criteria.length ? (
        <span className="sm t2">Add and save a criterion to link a chat.</span>
      ) : !starting ? (
        <div className="row wrap">
          <select
            className="in min0 grow"
            aria-label="Existing chat"
            value={choice}
            disabled={busy || locked}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Choose a chat…</option>
            {parents
              .filter((s) => !s.archived && board.bindings[s.id] !== task.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="btn"
            disabled={busy || locked || !existing}
            onClick={() =>
              existing &&
              (board.bindings[existing.id]
                ? confirm({
                    session: existing,
                    previousId: board.bindings[existing.id]!,
                    revision: task.revision,
                  })
                : link(existing))
            }
          >
            Link chat
          </button>
          {!task.completed && (
            <button type="button" className="btn" disabled={locked || busy} onClick={() => start(true)}>
              {linked.length ? 'Start another chat' : 'Start with agent'}
            </button>
          )}
        </div>
      ) : (
        <StartChat
          key={task.id}
          board={board}
          task={task}
          repo={repo}
          locked={locked}
          cancel={() => start(false)}
          created={show}
        />
      )}
      {replace && (
        <ConfirmModal
          title="Change linked task?"
          body={`“${replace.session.title}” and its child agents will now track “${task.title}”. The previous card keeps its chat history.`}
          busy={busy}
          onCancel={() => confirm(undefined)}
          onConfirm={() => link(replace.session, replace.previousId, replace.revision)}
          confirmLabel="Change task"
        />
      )}
    </div>
  );
}
function Delivery({ id, send, open }: { id: string; send: string; open: (id: string) => void }) {
  const { items, error } = useTranscript(id);
  const actions = useSessionActions(id);
  const item = items.find((i) => i.kind === 'user' && i.clientSendId === send);
  const delivery = item?.kind === 'user' ? item.delivery : undefined;
  const [retry, busy] = useAction(async () => {
    if (item) await actions.unsent(item.id, 'send');
  });
  return (
    <StatusNote
      tone={
        delivery === 'sent'
          ? 'ok'
          : error || delivery === 'unconfirmed' || delivery === 'not-sent'
            ? 'warn'
            : 'busy'
      }
      title={
        delivery === 'sent'
          ? 'Prompt delivered'
          : delivery === 'not-sent'
            ? 'Chat created · Prompt not sent'
            : error || delivery === 'unconfirmed'
              ? 'Chat created · Check delivery in chat'
              : 'Chat created · Waiting for delivery…'
      }
    >
      {delivery === 'not-sent' && (
        <button type="button" className="btn" disabled={busy} onClick={() => retry()}>
          Retry
        </button>
      )}
      <button type="button" className="btn" onClick={() => open(id)}>
        Open chat
      </button>
    </StatusNote>
  );
}
function StartChat({
  board,
  task,
  repo,
  locked,
  cancel,
  created,
}: Pick<Props, 'board' | 'task' | 'repo' | 'locked'> & {
  cancel: () => void;
  created: (result: { id: string; send: string }) => void;
}) {
  const { api } = useApp();
  const defaults = useNewSessionDefaults();
  const { agents } = useAgentList();
  const { list } = useWorktrees(repo.kind === 'folder' ? undefined : repo.id);
  const [backend, pick] = useState('');
  const info = agents?.find((a) => a.backend === (backend || defaults.info?.backend));
  const [mode, setMode] = useState<ApprovalMode | null>(null);
  const [checkout, setCheckout] = useState('main');
  const [model, setModel] = useState<string>();
  const external = !!task.sourceUrl;
  const [prompt, write] = useState(() => openingPrompt(task));
  const [send] = useState(() => crypto.randomUUID().replaceAll('-', ''));
  const configured = useDefaultMode(info?.backend);
  const effectiveMode = external
    ? (mode ?? 'ask')
    : resolveDraftMode(mode, undefined, backend ? configured : defaults.mode, info?.modes);
  const [ask, confirm] = useState(false);
  const [start, busy] = useAction(async () => {
    if (!info) return;
    const s = await api.call('session.create', {
      repoId: repo.id,
      backend: info.backend,
      provider: info.provider,
      mode: effectiveMode,
      worktree: checkout === 'main' || checkout === 'new' ? checkout : { path: checkout },
      title: external ? 'GitHub issue' : task.title,
      prompt,
      model: (model ?? (!backend ? defaults.model : undefined)) || undefined,
      effort: !backend && model === undefined ? defaults.effort : undefined,
      taskStart: {
        taskId: task.id,
        revision: task.revision,
        boardRevision: board.revision,
        externalMode: external ? effectiveMode : undefined,
        clientSendId: send,
      },
    });
    created({ id: s.id, send });
  });
  return (
    <div className="stack gap-2">
      <div className="row wrap">
        <select
          className="in"
          aria-label="Agent"
          disabled={busy}
          value={info?.backend ?? ''}
          onChange={(e) => {
            pick(e.target.value);
            setMode(null);
            setModel('');
          }}
        >
          {agents?.map((a) => (
            <option key={a.backend} value={a.backend} disabled={!backendReady(a).ok}>
              {PROVIDERS[a.provider].label} · {a.backend}
            </option>
          ))}
        </select>
        <select
          className="in"
          disabled={busy}
          aria-label="Model"
          value={model ?? defaults.model ?? ''}
          onChange={(e) => setModel(e.target.value)}
        >
          <option value="">Default model</option>
          {info?.models?.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <select
          className="in"
          disabled={busy}
          aria-label="Permissions"
          value={effectiveMode}
          onChange={(e) => setMode(e.target.value as ApprovalMode)}
        >
          {external && !info?.modes.some((m) => m.mode === 'ask' && m.native !== null) && (
            <option value="ask" disabled>
              Choose permissions
            </option>
          )}
          {info?.modes
            .filter((m) => m.native !== null)
            .map((m) => (
              <option key={m.mode} value={m.mode}>
                {MODES[m.mode].label}
              </option>
            ))}
        </select>
        <select
          className="in"
          disabled={busy}
          aria-label="Checkout"
          value={checkout}
          onChange={(e) => setCheckout(e.target.value)}
        >
          <option value="main">{repo.path}</option>
          {repo.kind !== 'folder' && <option value="new">New worktree</option>}
          {list
            .filter((w) => w.path !== repo.path)
            .map((w) => (
              <option key={w.path} value={w.path}>
                {w.path}
              </option>
            ))}
        </select>
      </div>
      <label className="stack gap-1">
        {external && (
          <span className="t2 sm">External GitHub issue · Review it and write your own instructions.</span>
        )}
        Opening prompt
        <TextArea
          className="in"
          rows={5}
          value={prompt}
          disabled={busy}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      {!backendReady(info).ok && (
        <div className="t2 sm">
          {defaults.loading ? 'Checking agents…' : 'Connect an agent in Agent first.'}
        </div>
      )}
      <div className="row wrap">
        <button type="button" className="btn ghost" onClick={cancel} disabled={busy}>
          Back
        </button>
        <button
          type="button"
          className="btn pri"
          disabled={
            busy ||
            locked ||
            !backendReady(info).ok ||
            !prompt.trim() ||
            (external &&
              (prompt.trim() === task.title.trim() ||
                !info?.modes.some((m) => m.mode === effectiveMode && m.native !== null)))
          }
          onClick={() =>
            effectiveMode === 'yolo' || (external && effectiveMode !== 'ask') ? confirm(true) : start()
          }
        >
          {busy ? 'Starting…' : 'Start and send'}
        </button>
      </div>
      {ask && (
        <ConfirmModal
          title={'Start in ' + MODES[effectiveMode].label + '?'}
          body={
            effectiveMode === 'yolo'
              ? 'This session can run tools without asking for permission.'
              : 'You are changing permissions for a task from an external issue.'
          }
          danger
          confirmLabel={'Start in ' + MODES[effectiveMode].label}
          onCancel={() => confirm(false)}
          onConfirm={() => {
            confirm(false);
            void start();
          }}
        />
      )}
    </div>
  );
}
