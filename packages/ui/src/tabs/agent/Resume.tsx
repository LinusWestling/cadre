import type { AgentBackendInfo, BackendId, SessionSummary } from '@aieditor/shared';
import { useEffect, useMemo, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useRpc } from '../../api/hooks.ts';
import { Segmented } from '../../design/controls.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';

/** Resume chips mix providers, so they name the CLI itself. */
const CLI_LABEL: Record<BackendId, string> = {
  'claude-native': 'Claude Code',
  'claude-acp': 'Claude Code',
  'codex-acp': 'Codex',
  'antigravity-acp': 'Antigravity',
  'gemini-cli-acp': 'Gemini CLI',
  'kimi-acp': 'Kimi Code',
  'minimax-acp': 'MiniMax Code',
  'grok-acp': 'Grok Build',
  'muse-acp': 'Muse Code',
  'copilot-acp': 'GitHub Copilot',
  'mistral-acp': 'Mistral Vibe',
};

/** Resume a past CLI session (session.external.list → session.resume). */
export function ResumeList({
  repoId,
  agents,
  onCreated,
  onNew,
}: {
  repoId: string;
  agents: AgentBackendInfo[] | null;
  onCreated: (s: SessionSummary) => void;
  onNew: () => void;
}) {
  const { api } = useApp();
  const can = useMemo(() => (agents ?? []).filter((a) => a.installed && a.capabilities.list), [agents]);
  // Two backends of one CLI (Claude native and ACP) need telling apart.
  const chip = (b: BackendId) => {
    const p = can.find((a) => a.backend === b)?.provider;
    const twin = can.filter((a) => a.provider === p).length > 1;
    return twin ? `${CLI_LABEL[b]} · ${b.endsWith('-native') ? 'native' : 'ACP'}` : CLI_LABEL[b];
  };
  const [backend, setBackend] = useState<BackendId | undefined>(can[0]?.backend);
  useEffect(() => {
    if (!backend && can[0]) setBackend(can[0].backend);
  }, [can, backend]);
  const past = useRpc('session.external.list', backend ? { repoId, backend } : null);
  const list = past.data ?? null;
  const err = past.error?.message ?? null;
  // The daemon makes a new session for every call: one at a time.
  const [resume, resuming] = useAction(async (backend: BackendId, externalId: string) =>
    onCreated(await api.call('session.resume', { repoId, backend, externalId })),
  );
  return (
    <div className="stack gap-3" data-testid="resume-list">
      {can.length === 0 ? (
        <div className="t3 sm">No installed agent can list its past sessions.</div>
      ) : (
        <>
          <Segmented
            ariaLabel="CLI"
            value={backend ?? ''}
            onChange={(b) => setBackend(b as BackendId)}
            options={can.map((a) => ({
              value: a.backend,
              label: (
                <>
                  <Avatar provider={a.provider} size="s" />
                  {chip(a.backend)}
                </>
              ),
            }))}
          />
          <div className="stack ag-resume">
            {err && <div className="bad-t sm">{err}</div>}
            {!list && !err && <div className="t3 sm">Asking the CLI…</div>}
            {list?.length === 0 && backend && (
              <div className="stack t3 sm ag-resume-empty" data-testid="resume-empty">
                <span>
                  No past {chip(backend)} sessions in this repository yet. Sessions you run here, in the app
                  or with the CLI in this folder, show up in this list.
                </span>
                <button type="button" className="btn sm" onClick={onNew}>
                  <Icon name="plus" size="s" />
                  Start a new session
                </button>
              </div>
            )}
            {list?.map((x) => (
              <button
                type="button"
                key={x.externalId}
                className="opt ag-row"
                disabled={resuming}
                onClick={() => void resume(x.backend, x.externalId)}
              >
                <Icon name="history" size="s" />
                <div className="grow">
                  <b className="sm">{x.title}</b>
                  <div className="t3 xs mono">{x.externalId}</div>
                </div>
                <span className="t3 xs">{x.updatedAt ? new Date(x.updatedAt).toLocaleString() : ''}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** "Resume a CLI session": the list of past CLI sessions in a small dialog (opened from the + button's menu). */
export function ResumeDialog({
  repoId,
  agents,
  onClose,
  onCreated,
}: {
  repoId: string;
  agents: AgentBackendInfo[] | null;
  onClose: () => void;
  onCreated: (s: SessionSummary) => void;
}) {
  return (
    <Modal title="Resume a past CLI session" width={600} closeButton onClose={onClose} testId="resume-dialog">
      <ResumeList repoId={repoId} agents={agents} onCreated={onCreated} onNew={onClose} />
    </Modal>
  );
}
