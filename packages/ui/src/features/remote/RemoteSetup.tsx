import type { RemoteProviderId, RemoteSetupStep } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Dot } from '../../design/Dot.tsx';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { CopyButton } from '../../domains/CopyButton.tsx';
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

function SetupCheck({
  state,
  children,
}: {
  state: 'ok' | 'run' | 'todo' | 'bad';
  children: React.ReactNode;
}) {
  const tones = { ok: 'ok', run: 'run', todo: 'idle', bad: 'err' } as const;
  const labels = { ok: 'Complete', run: 'In progress', todo: 'Pending', bad: 'Failed' };
  return (
    <div className="row gap-2 sm">
      <span role="img" aria-label={labels[state]}>
        <Dot tone={tones[state]} />
      </span>
      <span>{children}</span>
    </div>
  );
}

const CF_STEPS: Array<[RemoteSetupStep, string]> = [
  ['login', 'Cloudflare sign-in'],
  ['tunnel', 'Named tunnel'],
  ['dns', 'DNS record'],
  ['access-test', 'Access test'],
  ['serve', 'Tunnel open'],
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
      accessEmail: email.trim() || null,
    }),
  );
  const stepIdx = (s?: RemoteSetupStep) => CF_STEPS.findIndex(([k]) => k === s);
  const cur = mine ? stepIdx(status.step) : -1;
  const failed = mine && status.state === 'error';
  const starting = mine && status.state === 'starting';
  const on = mine && status.state === 'on';
  const disabled = enabling || starting || on;
  const st = (i: number, key: RemoteSetupStep): 'ok' | 'run' | 'todo' | 'bad' => {
    if (on) return 'ok';
    if (key === 'login' && cf?.ready && cur < 0) return 'ok';
    if (cur < 0) return 'todo';
    if (i < cur) return 'ok';
    if (i === cur) return failed ? 'bad' : 'run';
    return 'todo';
  };
  return (
    <div className="stack rsetup" data-testid="remote-setup-cf">
      <SettingsGroup title="Cloudflare">
        <SettingsRow label="Hostname" hint="Use a domain with Cloudflare DNS." control>
          <span className="in mono">
            <input
              disabled={disabled}
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="code.example.com"
              autoCapitalize="none"
              spellCheck={false}
            />
          </span>
        </SettingsRow>
        <SettingsRow
          label="Email"
          hint="Set access in Cloudflare. This email only appears in instructions."
          control
        >
          <span className="in">
            <input
              disabled={disabled}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              type="email"
            />
          </span>
        </SettingsRow>
        <div className="settings-block stack">
          <SetupCheck
            state={
              failed && status.step === 'detect'
                ? 'bad'
                : providers.loading
                  ? 'run'
                  : cf?.installed
                    ? 'ok'
                    : 'bad'
            }
          >
            <span className="mono">cloudflared</span>{' '}
            {providers.loading ? 'checking' : cf?.installed ? 'installed' : 'unavailable'}
          </SetupCheck>
          {CF_STEPS.map(([key, label], i) => (
            <SetupCheck key={key} state={st(i, key)}>
              {label}
            </SetupCheck>
          ))}
          <div className="t2 sm">
            In Cloudflare Zero Trust, add an Access application for {host.trim() || 'the hostname'} and allow
            only {email.trim() || 'your email'}. The app stays closed until the Access test passes.
          </div>
        </div>
      </SettingsGroup>
      {mine && status.actionUrl && (
        <div className="row gap-2">
          <span className="sm">Open in browser</span>
          <span className="mono xs ell" title={status.actionUrl}>
            {status.actionUrl}
          </span>
          <CopyButton text={status.actionUrl} label="Copy sign-in URL" />
        </div>
      )}
      {failed && (
        <div className="warn-t sm" role="alert">
          {status.error}
        </div>
      )}
      {providers.error && (
        <div className="warn-t sm" role="alert">
          {providers.error.message}
        </div>
      )}
      {!cf?.installed && !providers.loading && (
        <div className="row gap-2">
          {!providers.error && (
            <span className="t2 sm">
              Install <code>cloudflared</code> from Cloudflare or your package manager.
            </span>
          )}
          <button type="button" className="btn sm" onClick={providers.reload}>
            Retry
          </button>
        </div>
      )}
      <div className="ft">
        <BackButton onClick={onBack} />
        {!on && (
          <button
            type="button"
            className="btn pri"
            disabled={!cf?.installed || !host.trim() || disabled}
            onClick={() => void enable()}
          >
            {starting ? 'Setting up…' : failed ? 'Retry' : 'Next'}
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
      <SettingsGroup title="Tailscale">
        <div className="settings-block stack">
          {ts?.ready && ts.hostname && (
            <SetupCheck state="ok">
              Connected as <span className="mono">{ts.hostname}</span>
            </SetupCheck>
          )}
          {check === 'checking' && <SetupCheck state="run">Checking Tailscale…</SetupCheck>}
          {check === 'error' && <SetupCheck state="bad">Could not check Tailscale</SetupCheck>}
          {check === 'install' && (
            <>
              <SetupCheck state="bad">Tailscale missing</SetupCheck>
              <div className="t2 sm">Install Tailscale and sign in.</div>
            </>
          )}
          {check === 'connect' && (
            <SetupCheck state="bad">{ts?.problem ?? 'Open Tailscale and connect.'}</SetupCheck>
          )}
          {check === 'https' && (
            <>
              <SetupCheck state="todo">HTTPS certificates are off</SetupCheck>
              <div className="t2 sm">
                In Tailscale DNS settings, turn on MagicDNS if needed and choose <b>Enable HTTPS</b>. Your
                computer and network names will appear in public certificate logs.
              </div>
            </>
          )}
          {check === 'ready' && <SetupCheck state="ok">HTTPS certificates enabled</SetupCheck>}
          {mine && status.state === 'error' && !['https', 'connect', 'install'].includes(check) && (
            <div className="warn-t sm" role="alert">
              {status.error}
            </div>
          )}
          {consentUrl && (
            <div>
              <a className="btn pri sm" href={consentUrl} target="_blank" rel="noopener noreferrer">
                Allow Serve
              </a>
            </div>
          )}
          {check !== 'checking' && check !== 'ready' && (
            <div className="row gap-2">
              {(check === 'install' || check === 'https') && (
                <a
                  className="btn pri sm"
                  href={check === 'install' ? TAILSCALE_DOWNLOAD_URL : TAILSCALE_DNS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {check === 'install' ? 'Download' : 'DNS settings'}
                </a>
              )}
              <button
                type="button"
                className="btn sm"
                onClick={providers.reload}
                disabled={providers.loading}
              >
                {providers.loading ? 'Checking…' : 'Retry'}
              </button>
            </div>
          )}
        </div>
      </SettingsGroup>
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
            {starting ? 'Starting…' : mine && status.state === 'error' ? 'Retry' : 'Next'}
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
