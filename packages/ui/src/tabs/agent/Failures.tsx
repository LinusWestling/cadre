import { type AgentBackendInfo, PROVIDERS, type SessionSummary } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { useLogin } from '../../domains/agents/useLogin.ts';
import { useSessionActions } from '../../domains/sessions/data.ts';
import { useApp } from '../../state/app.tsx';

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Agent process crashed (ag-crash): last output verbatim, edits kept, resume. */
export function CrashCard({
  s,
  text,
  at,
  changedFiles,
  active,
}: {
  s: SessionSummary;
  text: string;
  at: string;
  changedFiles: number;
  active: boolean;
}) {
  const { api } = useApp();
  const [head, ...rest] = text.split('\n');
  const exit = /exit (\d+)/.exec(head ?? '')?.[1];
  const stderr = rest.join('\n').trim();
  const label = PROVIDERS[s.provider].label;
  const [retry, busy] = useAction(() => api.call('session.retry', { sessionId: s.id }));
  return (
    <div className="tc bad" data-testid="crash-card">
      <div className="h">
        <span className="dot err" />
        <span className="ttl plain ag-ttl-b">{label} stopped unexpectedly</span>
        <span className="sp" />
        <span className="meta">
          {exit ? `exit ${exit} · ` : ''}
          {time(at)}
        </span>
      </div>
      {stderr && (
        <div className="out ag-wrap">
          <i>{s.backend} stderr (last lines)</i>
          {'\n'}
          <em>{stderr}</em>
        </div>
      )}
      {active && (
        <div className="bd stack gap-3">
          <div className="t2 sm">
            {changedFiles > 0
              ? `Its ${changedFiles} file change${changedFiles === 1 ? ' is' : 's are'} kept. `
              : ''}
            Resuming reloads the conversation where {label} supports it.
          </div>
          <div className="acts">
            <button type="button" className="btn pri" disabled={busy} onClick={() => void retry()}>
              <Icon name="refresh" size="s" />
              Resume session
            </button>
            {stderr && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => navigator.clipboard?.writeText(stderr)}
              >
                <Icon name="copy" size="s" />
                Copy output
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Login expired: run the provider's own flow, or confirm one done elsewhere; the daemon resumes the sessions. */
export function LoginCard({
  s,
  text,
  info,
  active,
}: {
  s: SessionSummary;
  text: string;
  info: AgentBackendInfo | undefined;
  active: boolean;
}) {
  const label = PROVIDERS[s.provider].label;
  const [manual, setManual] = useState(false);
  const { command, logIn, loginDone, busy } = useLogin(s.provider, info, s.worktreePath);
  if (!active)
    return (
      <div className="tc" data-testid="login-past">
        <div className="h">
          <Icon name="lock" size="s" />
          <span className="ttl plain t2">Stopped here: the {label} login had expired</span>
        </div>
      </div>
    );
  return (
    <div className="tc warn" data-testid="login-card">
      <div className="h">
        <Icon name="lock" size="s" />
        <span className="ttl plain ag-ttl-b">{label} needs you to log in again</span>
        <span className="sp" />
        <span className="meta">from {s.backend.replace(/-acp$/, '')}</span>
      </div>
      <div className="out ag-wrap">
        <u>{text}</u>
      </div>
      <div className="bd stack gap-3">
        <div className="t2 sm">
          {command
            ? `Log in with ${label} itself, here or in any terminal. Every waiting session then goes on where it stopped.`
            : s.backend === 'claude-acp'
              ? `${label} over ACP uses an API key (ANTHROPIC_API_KEY). Set it, then confirm below.`
              : `Log in with ${label} itself in any terminal, then confirm below.`}
        </div>
        <div className="acts">
          {command && (
            <button
              type="button"
              className="btn pri"
              onClick={() => setManual(!logIn())}
              data-testid="sign-in"
            >
              <Icon name="term" size="s" />
              Log in in terminal
            </button>
          )}
          <button
            type="button"
            className={command ? 'btn' : 'btn pri'}
            disabled={busy}
            onClick={() => void loginDone()}
            data-testid="signed-in"
          >
            <Icon name="refresh" size="s" />I have logged in
          </button>
        </div>
        {manual && command && (
          <>
            <div className="cmd">{command.join(' ')}</div>
            <div className="acts">
              <span className="t2 sm">Run {label}’s own login in a terminal.</span>
              <span className="sp" />
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => navigator.clipboard?.writeText(command.join(' '))}
              >
                <Icon name="copy" size="s" />
                Copy
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Rate limited, retrying (ag-rate): counts down to the retry; Retry now / Stop session. */
export function RateCard({ s, text, active }: { s: SessionSummary; text: string; active: boolean }) {
  const actions = useSessionActions(s.id);
  const [msg, ...rest] = text.split('\n');
  const info = rest.join(' ');
  const at = /retrying at (\S+)/.exec(info)?.[1];
  const attempt = /attempt (\d+ of \d+)/.exec(info)?.[1];
  // The CLI retries on its own schedule; only Stop makes sense then.
  const cliRetries = /cli retries/.test(info);
  const now = useNow(500, active);
  const left = at ? Math.max(0, Math.ceil((Date.parse(at) - now) / 1000)) : 0;
  const label = PROVIDERS[s.provider].label;
  return (
    <div className="tc warn" data-testid="rate-card">
      <div className="h">
        <Icon name="history" size="s" />
        <span className="ttl plain ag-ttl-b">Rate limited by the {label} API</span>
        <span className="sp" />
        {attempt && <span className="meta">attempt {attempt}</span>}
      </div>
      <div className="out ag-wrap">
        <u>{msg}</u>
        {active && (
          <>
            {'\n'}
            <i>{left > 0 ? `retrying in ${left} s` : 'retrying…'}</i>
          </>
        )}
      </div>
      {active && (
        <div className="bd acts">
          {cliRetries ? (
            <span className="t2 sm">{label} retries on its own.</span>
          ) : (
            <button type="button" className="btn" onClick={() => void actions.retry()}>
              Retry now
            </button>
          )}
          <button type="button" className="btn ghost" onClick={() => void actions.cancel()}>
            Stop session
          </button>
        </div>
      )}
    </div>
  );
}
