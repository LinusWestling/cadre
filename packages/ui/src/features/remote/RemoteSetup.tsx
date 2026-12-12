import { APP_NAME, type RemoteProviderId, type RemoteSetupStep } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { useProviders, useRemoteStatus } from '../../domains/remote/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import {
  type RemoteChoice,
  TAILSCALE_DNS_URL,
  TAILSCALE_DOWNLOAD_URL,
  TAILSCALE_PHONE_SETUP,
  tailscaleConsentUrl,
  tailscaleSetupCheck,
} from './logic.ts';
import './remote.css';

function Ck({ state, children }: { state: 'ok' | 'run' | 'todo' | 'bad'; children: React.ReactNode }) {
  return (
    <div className={`ck${state === 'todo' ? ' t3' : ''}`}>
      {state === 'ok' && (
        <span className="ic ok">
          <Icon name="check" size="s" />
        </span>
      )}
      {state === 'run' && <span className="ic run" />}
      {state === 'todo' && <span className="ic todo" />}
      {state === 'bad' && (
        <span className="ic bad">
          <Icon name="x" size="s" />
        </span>
      )}
      <span>{children}</span>
    </div>
  );
}

const CF_STEPS: Array<[RemoteSetupStep, string]> = [
  ['login', 'Signed in to Cloudflare in your browser'],
  ['tunnel', 'Named tunnel'],
  ['dns', 'DNS for the app and preview hostnames'],
  ['access-test', 'Test: a request without sign-in must be refused'],
  ['serve', 'Tunnel open to the app'],
];

/**
 * ob-remote / ob-remote-cf. `bare`: body only, for a host that renders its own title and
 * Back/Continue footer (onboarding); the provider actions (Turn on, Set up) stay in the body.
 */
export function RemoteSetup({
  onDone,
  onSkip,
  onPair,
  initialProvider,
  bare = false,
}: {
  onDone: () => void;
  onSkip?: () => void;
  onPair?: () => void;
  initialProvider?: RemoteProviderId;
  bare?: boolean;
}) {
  const { api } = useApp();
  const status = useRemoteStatus();
  const { settings } = useSettings();
  const providers = useProviders();
  const ts = providers.info.tailscale;
  const cf = providers.info.cloudflare;
  const [picked, setChoice] = useState<RemoteChoice | undefined>(initialProvider);
  const choice = picked ?? status.provider ?? (ts?.installed ? 'tailscale' : 'none');
  const tsCheck = tailscaleSetupCheck(ts, providers.loading, !!providers.error);
  const [cfView, setCfView] = useState(false);
  const [host, setHost] = useState('');
  const [email, setEmail] = useState('');
  const openCloudflare = () => {
    setHost(settings?.remote.hostname ?? '');
    setEmail(settings?.remote.accessEmail ?? '');
    setCfView(true);
  };

  const [enable, enabling] = useAction(async (provider: RemoteProviderId) => {
    await api.call('remote.enable', {
      provider,
      ...(provider === 'cloudflare'
        ? { hostname: host.trim(), ...(email.trim() ? { accessEmail: email.trim() } : {}) }
        : {}),
    });
  });

  const tsConsentUrl = status.provider === 'tailscale' ? tailscaleConsentUrl(status.actionUrl) : undefined;
  const tsOn = status.provider === 'tailscale' && status.state === 'on';
  const cfOn = status.provider === 'cloudflare' && status.state === 'on';
  const starting = status.state === 'starting';

  if (cfView) {
    const stepIdx = (s?: RemoteSetupStep) => CF_STEPS.findIndex(([k]) => k === s);
    const cur = status.provider === 'cloudflare' ? stepIdx(status.step) : -1;
    const failed = status.provider === 'cloudflare' && status.state === 'error';
    const st = (i: number, key: RemoteSetupStep): 'ok' | 'run' | 'todo' | 'bad' => {
      if (cfOn) return 'ok';
      if (key === 'login' && cf?.ready && cur < 0) return 'ok';
      if (cur < 0) return failed && i === 0 ? 'bad' : 'todo';
      if (i < cur) return 'ok';
      if (i === cur) return failed ? 'bad' : 'run';
      return 'todo';
    };
    return (
      <div className="stack rsetup" data-testid="remote-setup-cf">
        <div>
          <div className={bare ? 'lg' : 'xxl'}>Cloudflare Tunnel + Access</div>
          <div className="t2 sub">Needs a domain whose DNS is on Cloudflare.</div>
        </div>
        <label className="field">
          <span className="lbl">Hostname</span>
          <span className="in mono">
            <input
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="code.example.com"
              autoCapitalize="none"
              spellCheck={false}
            />
          </span>
        </label>
        <label className="field">
          <span className="lbl">Allowed email</span>
          <span className="in">
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              type="email"
            />
          </span>
        </label>
        <div className="card pad stack">
          <Ck state={cf?.installed ? 'ok' : 'bad'}>
            <span className="mono">cloudflared</span>{' '}
            {cf?.installed ? `found${cf.version ? ` · ${cf.version}` : ''}` : 'not installed'}
          </Ck>
          {CF_STEPS.map(([key, label], i) => (
            <Ck key={key} state={st(i, key)}>
              {label}
            </Ck>
          ))}
          <Ck state={cfOn ? 'ok' : 'todo'}>
            Access policy: only {email.trim() || status.accessEmail || 'the allowed email'} (set it up in
            Cloudflare Zero Trust)
          </Ck>
        </div>
        {status.provider === 'cloudflare' && status.actionUrl && (
          <div className="chip warn">
            Finish in your browser: <span className="mono xs ell">{status.actionUrl}</span>
          </div>
        )}
        {failed && <div className="chip bad fit">{status.error}</div>}
        {!cf?.installed && (
          <div className="t2 sm">
            Install <span className="mono">cloudflared</span> from Cloudflare’s site or your package manager,
            then{' '}
            <button type="button" className="btn sm ghost" onClick={providers.reload}>
              check again
            </button>
          </div>
        )}
        <div className="t3 sm">The tunnel stays closed until the Access test passes.</div>
        <div className={bare ? 'row end' : 'ft'}>
          <button type="button" className={`btn ghost${bare ? '' : ' lg'}`} onClick={() => setCfView(false)}>
            Back
          </button>
          {cfOn ? (
            bare ? (
              <span className="chip ok">Remote access is on</span>
            ) : (
              <button type="button" className="btn pri lg" onClick={onDone}>
                Continue
              </button>
            )
          ) : (
            <button
              type="button"
              className={`btn pri${bare ? '' : ' lg'}`}
              disabled={!cf?.installed || !host.trim() || starting}
              onClick={() => void enable('cloudflare')}
            >
              {starting && status.provider === 'cloudflare' ? 'Setting up…' : failed ? 'Try again' : 'Set up'}
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="stack rsetup" data-testid="remote-setup">
      {!bare && (
        <div>
          <div className="xxl">Reach it from your phone</div>
          <div className="t2 sub">Optional. Works only while {APP_NAME} is open on this computer.</div>
        </div>
      )}
      <div className="stack rsetup" role="radiogroup" aria-label="How your phone reaches this computer">
        <ChoiceRow
          on={choice === 'tailscale'}
          onClick={() => setChoice('tailscale')}
          label="Tailscale"
          description="Private network · no domain needed"
        />
        <ChoiceRow
          on={choice === 'cloudflare'}
          onClick={() => setChoice('cloudflare')}
          label="Cloudflare Tunnel + Access"
          description="Needs a Cloudflare domain and an Access policy for your email."
        />
        <ChoiceRow on={choice === 'none'} onClick={() => setChoice('none')} label="Not now" />
      </div>
      {choice === 'tailscale' && (
        <div className="card pad stack">
          {ts?.ready && ts.hostname && (
            <Ck state="ok">
              Tailscale running · <span className="mono">{ts.hostname}</span>
            </Ck>
          )}
          {tsCheck === 'checking' && <Ck state="run">Checking Tailscale…</Ck>}
          {tsCheck === 'error' && <Ck state="bad">Could not check Tailscale</Ck>}
          {tsCheck === 'install' && (
            <>
              <Ck state="bad">Tailscale is not installed on this computer</Ck>
              <div className="t2 sm">Install Tailscale on this computer, then open it and sign in.</div>
            </>
          )}
          {tsCheck === 'connect' && (
            <Ck state="bad">{ts?.problem ?? 'Open Tailscale on this computer and connect.'}</Ck>
          )}
          {tsCheck === 'https' && (
            <>
              <Ck state="todo">HTTPS certificates are off</Ck>
              <div className="t2 sm">
                In Tailscale DNS settings, turn on MagicDNS if needed. Under <b>HTTPS Certificates</b>, choose{' '}
                <b>Enable HTTPS</b> and acknowledge that the computer and Tailscale network names will appear
                in public certificate logs.
              </div>
            </>
          )}
          {tsCheck === 'ready' && <Ck state="ok">HTTPS certificates enabled</Ck>}
          {tsOn && <div className="t2 sm">{TAILSCALE_PHONE_SETUP}</div>}
          {status.provider === 'tailscale' &&
            status.state === 'error' &&
            !['https', 'connect', 'install'].includes(tsCheck) && (
              <div className="chip bad wrap">{status.error}</div>
            )}
          {tsConsentUrl && (
            <div>
              <a className="btn pri sm" href={tsConsentUrl} target="_blank" rel="noopener noreferrer">
                Allow Serve in Tailscale
              </a>
            </div>
          )}
          {tsCheck !== 'checking' && (
            <div className="row gap-2">
              {(tsCheck === 'install' || tsCheck === 'https') && (
                <a
                  className="btn pri sm"
                  href={tsCheck === 'install' ? TAILSCALE_DOWNLOAD_URL : TAILSCALE_DNS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {tsCheck === 'install' ? 'Download Tailscale' : 'Open Tailscale DNS settings'}
                </a>
              )}
              {
                <button
                  type="button"
                  className="btn sm"
                  onClick={providers.reload}
                  disabled={providers.loading}
                >
                  {providers.loading ? 'Checking…' : 'Check again'}
                </button>
              }
            </div>
          )}
        </div>
      )}
      <div className={bare ? 'row end' : 'ft'}>
        {!bare && onSkip && (
          <button type="button" className="btn lg ghost" onClick={onSkip}>
            Back
          </button>
        )}
        {choice === 'tailscale' && tsOn ? (
          onPair || !bare ? (
            <button type="button" className="btn pri lg" onClick={onPair ?? onDone}>
              {onPair ? 'Pair your phone' : 'Continue'}
            </button>
          ) : (
            <span className="chip ok">Remote access is on</span>
          )
        ) : choice === 'tailscale' &&
          (tsCheck === 'ready' || (starting && status.provider === 'tailscale')) ? (
          <button
            type="button"
            className={bare ? 'btn pri' : 'btn pri lg'}
            disabled={starting || enabling}
            onClick={() => void enable('tailscale')}
            data-testid="remote-enable-ts"
          >
            {starting && status.provider === 'tailscale' ? 'Starting…' : 'Turn on Tailscale'}
          </button>
        ) : choice === 'cloudflare' ? (
          <button type="button" className={bare ? 'btn pri' : 'btn pri lg'} onClick={openCloudflare}>
            Set up Cloudflare…
          </button>
        ) : choice === 'none' && !bare ? (
          <button type="button" className="btn pri lg" onClick={onSkip ?? onDone}>
            Continue
          </button>
        ) : null}
      </div>
    </div>
  );
}
