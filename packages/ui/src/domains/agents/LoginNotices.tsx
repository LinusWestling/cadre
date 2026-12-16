import type { ProviderId } from '@aieditor/shared';
import { useEffect, useMemo } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { useNow } from '../../design/hooks/useNow.ts';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { useApp } from '../../state/app.tsx';
import { useSessions } from '../sessions/data.ts';
import { useAgents } from './data.ts';
import {
  type LoginNotice,
  loginExpiryKey,
  loginNoticeDismissed,
  loginNotices,
  loginNoticeText,
} from './login.ts';
import { useLogin } from './useLogin.ts';
import './login.css';

/** Provider login interruptions and upcoming expiry, mounted once on desktop and on each phone page that needs it. */
export function LoginNotices({ provider }: { provider?: ProviderId }) {
  const { list: sessions } = useSessions();
  const { agents = [], reload } = useAgents();
  const now = useNow(60_000);
  const notices = useMemo(() => loginNotices(sessions, agents, now), [sessions, agents, now]);
  // A login renewed elsewhere (on the computer, while the phone shows this) takes its warning away.
  const expiring = notices.some((n) => n.kind === 'expiring');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is the minute tick that asks again
  useEffect(() => {
    if (expiring) void reload().catch(() => {});
  }, [expiring, now, reload]);
  const shown = provider ? notices.filter((n) => n.provider === provider) : notices;
  if (shown.length === 0) return null;
  return (
    <div className="login-notices" data-testid="login-notices">
      {shown.map((notice) => (
        <LoginNoticeRow key={notice.provider} notice={notice} now={new Date(now)} />
      ))}
    </div>
  );
}

function LoginNoticeRow({ notice, now }: { notice: LoginNotice; now: Date }) {
  const { api, toast } = useApp();
  const { agents = [] } = useAgents();
  const info = agents.find((a) => a.backend === notice.backend);
  const { command, logIn, loginDone, busy } = useLogin(notice.provider, info);
  const [dismissed, setDismissed] = usePref(loginExpiryKey(notice.provider), '');
  if (loginNoticeDismissed(notice, dismissed)) return null;
  const phone = api.role !== 'desktop';
  const openLogin = () => {
    // No terminal drawer to run it in (the app is reconnecting).
    if (command && !logIn()) toast(`Run this in a terminal: ${command.join(' ')}`, 'error');
  };
  return (
    <div
      className="banner warn login-notice"
      role={notice.kind === 'needed' ? 'alert' : 'status'}
      data-testid={`login-notice-${notice.kind}`}
    >
      <Icon name={notice.kind === 'needed' ? 'lock' : 'warn'} size="s" />
      <span className="login-notice-text">
        {loginNoticeText(notice, now)}
        {phone ? ' Log in on your computer.' : ''}
      </span>
      <div className="login-notice-actions">
        {!phone && command && (
          <button type="button" className="btn sm pri" onClick={openLogin} data-testid="notice-login">
            <Icon name="term" size="s" />
            Log in
          </button>
        )}
        {notice.kind === 'needed' && (
          <button
            type="button"
            className={`btn sm${command ? '' : ' pri'}`}
            disabled={busy}
            onClick={() => void loginDone()}
            data-testid="notice-login-done"
          >
            <Icon name="refresh" size="s" />I have logged in
          </button>
        )}
        {notice.kind === 'expiring' && (
          <IconButton
            icon="x"
            label="Dismiss login warning"
            size="s"
            ghost
            onClick={() => setDismissed(notice.expiresAt)}
          />
        )}
      </div>
    </div>
  );
}
