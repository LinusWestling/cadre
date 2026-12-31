import {
  type AgentBackendInfo,
  APP_NAME,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { useRpc } from '../../../api/hooks.ts';
import { Checkbox } from '../../../design/controls.tsx';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import { TextArea } from '../../../domains/TextArea.tsx';
import { useApp } from '../../../state/app.tsx';
import { handoffClash } from './handoff.ts';
import '../../../domains/sessions/components/hub.css';

/**
 * ag-handoff: continue a paused (limit-hit) session with another provider. Never automatic (D35):
 * nothing starts until the user presses Start. The new session reads this chat via the hub's
 * read_session and gets the summary the user edited here. The paused session stays as it is.
 */
export function HandoffDialog({
  session,
  initialProvider,
  initialSummary,
  onClose,
  onStarted,
}: {
  session: SessionSummary;
  initialProvider?: ProviderId;
  initialSummary?: string;
  onClose: () => void;
  onStarted?: (s: SessionSummary) => void;
}) {
  const { api, repo, repos } = useApp();
  const { agents = [] } = useAgents();
  const others = (Object.keys(PROVIDERS) as ProviderId[]).filter((p) => p !== session.provider);
  const [provider, setProvider] = useState<ProviderId>(initialProvider ?? others[0] ?? 'claude');
  const [readChat, setReadChat] = useState(true);
  const [ownWorktree, setOwnWorktree] = useState(false);
  const [summary, setSummary] = useState(initialSummary ?? '');
  const info: AgentBackendInfo | undefined = agents.find((a) => a.provider === provider && a.installed);
  const ownLabel = PROVIDERS[session.provider].label;
  // Asked again here: the user may have run `git init` in the folder since the app opened it.
  const { data: fresh } = useRpc('repo.get', { repoId: session.repoId });
  const workspace =
    fresh ?? (repo?.id === session.repoId ? repo : repos.find((r) => r.id === session.repoId));
  const folder = workspace?.kind === 'folder';

  const [start, busy] = useAction(async () => {
    const s = await api.call('hub.handoff', {
      sessionId: session.id,
      provider,
      ...(info ? { backend: info.backend } : {}),
      summary,
      readChat,
      worktree: !folder && ownWorktree ? 'new' : 'same',
    });
    onStarted?.(s);
    onClose();
  });

  return (
    <Modal
      title={`Continue “${session.title}” with ${PROVIDERS[provider].label}`}
      lead={
        <>
          <Avatar provider={session.provider} size="l" />
          <Icon name="cr" size="s" />
          <Avatar provider={provider} size="l" />
        </>
      }
      size="l"
      onClose={onClose}
      testId="handoff-dialog"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy}
            onClick={() => void start()}
            data-testid="handoff-start"
          >
            Start {PROVIDERS[provider].label}
          </button>
        </>
      }
    >
      <div className="field">
        <span className="lbl t2 sm hub-lbl">Agent</span>
        <div className="row wrap">
          {others.map((p) => (
            <button
              type="button"
              key={p}
              className={`pill hub-pill${p === provider ? '' : ' ghost'}`}
              onClick={() => setProvider(p)}
              aria-pressed={p === provider}
            >
              <Avatar provider={p} size="s" />
              {PROVIDERS[p].label}
            </button>
          ))}
          {info?.login.plan && <span className="t3 xs">{info.login.plan}</span>}
        </div>
      </div>
      <div className="field">
        <span className="lbl t2 sm hub-lbl at-chk">Context</span>
        <div className="stack gap-1">
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is the control (a button) */}
          <label className="row sm hub-chk-row">
            <Checkbox on={readChat} onChange={setReadChat} label="Read this chat" />
            Let it read this chat first <span className="t3 xs">(read-only)</span>
          </label>
          {!folder && (
            // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is the control (a button)
            <label className="row sm hub-chk-row">
              <Checkbox on={!ownWorktree} onChange={(same) => setOwnWorktree(!same)} label="Same checkout" />
              Same checkout · {handoffClash(session.state, ownLabel, false)}
            </label>
          )}
          {folder && <div className="t2 sm">Same folder · {handoffClash(session.state, ownLabel, true)}</div>}
        </div>
      </div>
      <div className="field">
        <span className="lbl t2 sm hub-lbl">Summary</span>
        <TextArea
          className="in ta"
          rows={4}
          value={summary}
          placeholder="What should it finish? It also reads the chat."
          onChange={(e) => setSummary(e.target.value)}
          aria-label="Summary"
        />
      </div>
      <div className="t3 xs">
        Nothing starts until you press Start: {APP_NAME} never hands off on its own.{' '}
        {PROVIDERS[session.provider].label} keeps its own chat; nothing is merged or switched.
      </div>
    </Modal>
  );
}
