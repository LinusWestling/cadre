import type { RemoteProviderId, RemoteSetupStep } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { useProviders, useRemoteStatus } from '../../domains/remote/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import {
  TAILSCALE_DNS_URL,
  TAILSCALE_DOWNLOAD_URL,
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
  ['dns', 'DNS for the app hostname'],
  ['access-test', 'Test: a request without sign-in must be refused'],
  ['serve', 'Tunnel open to the app'],
];

/** What one provider still needs on this computer. Its host moves on by itself once the provider is on. */
export function RemoteSetup({ provider, onBack }: { provider: RemoteProviderId; onBack: () => void }) {
  return provider === 'tailscale' ? <Tailscale onBack={onBack} /> : <Cloudflare onBack={onBack} />;
}

function Cloudflare({ onBack }: { onBack: () => void }) {
  const { api } = useApp();
  const status = useRemoteStatus();
  const { settings } = useSettings();
  const providers = useProviders();
  const cf = providers.info.cloudflare;
  const mine = status.provider === 'cloudflare';
  const [hostInput, setHost] = useState<string>();
  const [emailInput, setEmail] = useState<string>();
  const host = hostInput ?? settings?.remote.hostname ?? '';
  const email = emailInput ?? settings?.remote.accessEmail ?? '';
  const [enable, enabling] = useAction(() =>
    api.call('remote.enable', {
      provider: 'cloudflare',
      hostname: host.trim(),
      ...(email.trim() ? { accessEmail: email.trim() } : {}),
    }),
  );
  const stepIdx = (s?: RemoteSetupStep) => CF_STEPS.findIndex(([k]) => k === s);
  const cur = mine ? stepIdx(status.step) : -1;
  const failed = mine && status.state === 'error';
  const starting = mine && status.state === 'starting';
  const on = mine && status.state === 'on';
  const st = (i: number, key: RemoteSetupStep): 'ok' | 'run' | 'todo' | 'bad' => {
    if (on) return 'ok';
    if (key === 'login' && cf?.ready && cur < 0) return 'ok';
    if (cur < 0) return failed && i === 0 ? 'bad' : 'todo';
    if (i < cur) return 'ok';
    if (i === cur) return failed ? 'bad' : 'run';
    return 'todo';
  };
  return (
    <div className="stack rsetup" data-testid="remote-setup-cf">
      <div>
        <b className="lg">Cloudflare Tunnel + Access</b>
        <div className="t2 sm">Needs a domain whose DNS is on Cloudflare.</div>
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
        <Ck state={on ? 'ok' : 'todo'}>
          Access policy: only {email.trim() || status.accessEmail || 'the allowed email'} (set it up in
          Cloudflare Zero Trust)
        </Ck>
      </div>
      {mine && status.actionUrl && (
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
      <div className="ft">
        <BackButton onClick={onBack} />
        {!on && (
          <button
            type="button"
            className="btn pri"
            disabled={!cf?.installed || !host.trim() || starting || enabling}
            onClick={() => void enable()}
          >
            {starting ? 'Setting up…' : failed ? 'Try again' : 'Set up'}
          </button>
        )}
      </div>
    </div>
  );
}

function Tailscale({ onBack }: { onBack: () => void }) {
  const { api } = useApp();
  const status = useRemoteStatus();
  const providers = useProviders();
  const ts = providers.info.tailscale;
  const mine = status.provider === 'tailscale';
  const starting = mine && status.state === 'starting';
  const check = tailscaleSetupCheck(ts, providers.loading, !!providers.error);
  const consentUrl = mine ? tailscaleConsentUrl(status.actionUrl) : undefined;
  const [enable, enabling] = useAction(() => api.call('remote.enable', { provider: 'tailscale' }));

  return (
    <div className="stack rsetup" data-testid="remote-setup-ts">
      <b className="lg">Tailscale</b>
      <div className="card pad stack">
        {ts?.ready && ts.hostname && (
          <Ck state="ok">
            Tailscale running · <span className="mono">{ts.hostname}</span>
          </Ck>
        )}
        {check === 'checking' && <Ck state="run">Checking Tailscale…</Ck>}
        {check === 'error' && <Ck state="bad">Could not check Tailscale</Ck>}
        {check === 'install' && (
          <>
            <Ck state="bad">Tailscale is not installed on this computer</Ck>
            <div className="t2 sm">Install Tailscale on this computer, then open it and sign in.</div>
          </>
        )}
        {check === 'connect' && (
          <Ck state="bad">{ts?.problem ?? 'Open Tailscale on this computer and connect.'}</Ck>
        )}
        {check === 'https' && (
          <>
            <Ck state="todo">HTTPS certificates are off</Ck>
            <div className="t2 sm">
              In Tailscale DNS settings, turn on MagicDNS if needed. Under <b>HTTPS Certificates</b>, choose{' '}
              <b>Enable HTTPS</b> and acknowledge that the computer and Tailscale network names will appear in
              public certificate logs.
            </div>
          </>
        )}
        {check === 'ready' && <Ck state="ok">HTTPS certificates enabled</Ck>}
        {mine && status.state === 'error' && !['https', 'connect', 'install'].includes(check) && (
          <div className="chip bad wrap">{status.error}</div>
        )}
        {consentUrl && (
          <div>
            <a className="btn pri sm" href={consentUrl} target="_blank" rel="noopener noreferrer">
              Allow Serve in Tailscale
            </a>
          </div>
        )}
        {check !== 'checking' && (
          <div className="row gap-2">
            {(check === 'install' || check === 'https') && (
              <a
                className="btn pri sm"
                href={check === 'install' ? TAILSCALE_DOWNLOAD_URL : TAILSCALE_DNS_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                {check === 'install' ? 'Download Tailscale' : 'Open Tailscale DNS settings'}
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
      <div className="ft">
        <BackButton onClick={onBack} />
        {(starting || (check === 'ready' && !(mine && status.state === 'on'))) && (
          <button
            type="button"
            className="btn pri"
            disabled={starting || enabling}
            onClick={() => void enable()}
            data-testid="remote-enable-ts"
          >
            {starting ? 'Starting…' : 'Turn on Tailscale'}
          </button>
        )}
      </div>
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn ghost" onClick={onClick}>
      Back
    </button>
  );
}
