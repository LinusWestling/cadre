import type {
  ConnectStatus,
  PairedDevice,
  RemoteProviderInfo,
  RemoteStatus,
  Settings,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  connectBlocked,
  savedStart,
  switchesFrom,
  tailscaleConsentUrl,
  tailscaleSetupCheck,
} from './logic.ts';

const running: RemoteProviderInfo = { id: 'tailscale', installed: true, ready: true };

describe('tailscaleSetupCheck', () => {
  it('distinguishes a missing installation from a failed or pending detection', () => {
    expect(tailscaleSetupCheck(undefined, true, false)).toBe('checking');
    expect(tailscaleSetupCheck(undefined, false, true)).toBe('error');
    expect(tailscaleSetupCheck({ ...running, installed: false, ready: false }, false, false)).toBe('install');
  });

  it('requires a connected client even when certificates are enabled', () => {
    expect(tailscaleSetupCheck({ ...running, ready: false, httpsReady: true }, false, false)).toBe('connect');
  });

  it('moves from the HTTPS setup step to ready after detection sees certificates', () => {
    expect(tailscaleSetupCheck({ ...running, httpsReady: false }, false, false)).toBe('https');
    expect(tailscaleSetupCheck({ ...running, httpsReady: true }, false, false)).toBe('ready');
  });
});

describe('tailscaleConsentUrl', () => {
  it('only links to HTTPS on the Tailscale domain', () => {
    const consent = 'https://login.tailscale.com/f/serve?node=abc';
    expect(tailscaleConsentUrl(consent)).toBe(consent);
    expect(tailscaleConsentUrl('https://tailscale.com/serve')).toBe('https://tailscale.com/serve');
    for (const url of [
      'http://login.tailscale.com/serve',
      'https://tailscale.com.example.org/serve',
      'https://nottailscale.com/serve',
      'https://tailscale.com@example.org/serve',
      'javascript:alert(1)',
    ]) {
      expect(tailscaleConsentUrl(url)).toBeUndefined();
    }
  });
});

describe('picking a pairing method', () => {
  const off: RemoteStatus = { provider: null, state: 'off', connectedDevices: 0 };
  const saved = { provider: null } as Settings['remote'];
  const ts = { ...running, httpsReady: true };
  const cf: RemoteProviderInfo = { id: 'cloudflare', installed: true, ready: true };

  it('starts Tailscale at once when this computer is ready, and asks for setup otherwise', () => {
    expect(savedStart('tailscale', off, [ts, cf], saved)).toEqual({ provider: 'tailscale' });
    expect(savedStart('tailscale', off, [running], saved)).toBeUndefined();
    expect(savedStart('tailscale', off, [{ ...ts, ready: false }], saved)).toBeUndefined();
    expect(savedStart('tailscale', off, [], saved)).toBeUndefined();
  });

  it('starts Cloudflare only with a hostname from an earlier setup', () => {
    expect(savedStart('cloudflare', off, [cf], saved)).toBeUndefined();
    expect(savedStart('cloudflare', off, [cf], { ...saved, hostname: 'code.example.com' })).toEqual({
      provider: 'cloudflare',
      hostname: 'code.example.com',
    });
  });

  it('leaves a provider that already runs alone, and tries a failed one again', () => {
    const at = (state: RemoteStatus['state']): RemoteStatus => ({ ...off, provider: 'tailscale', state });
    expect(savedStart('tailscale', at('on'), [ts], saved)).toBeUndefined();
    expect(savedStart('tailscale', at('starting'), [ts], saved)).toBeUndefined();
    expect(savedStart('tailscale', at('error'), [ts], saved)).toEqual({ provider: 'tailscale' });
  });

  it('asks before a switch only when phones would lose their way in', () => {
    const using: RemoteStatus = { ...off, provider: 'tailscale', state: 'on' };
    const phone = { id: 'p' } as PairedDevice;
    const relayed = { ...phone, connect: { access: 'full', locked: false } } as PairedDevice;
    expect(switchesFrom(using, 'cloudflare', [phone])).toBe('tailscale');
    expect(switchesFrom(using, 'cloudflare', [relayed])).toBeUndefined();
    expect(switchesFrom(using, 'tailscale', [phone])).toBeUndefined();
    expect(switchesFrom(off, 'cloudflare', [phone])).toBeUndefined();
  });

  it('says why Connect cannot take another phone', () => {
    const connect: ConnectStatus = { state: 'on', link: 'ready', needsPlan: false, phones: 4, maxPhones: 5 };
    expect(connectBlocked(connect)).toBeUndefined();
    expect(connectBlocked({ ...connect, state: 'off', phones: 0 })).toBeUndefined();
    expect(connectBlocked({ ...connect, phones: 5 })).toContain('Up to 5 phones');
    expect(connectBlocked({ ...connect, state: 'no-storage' })).toContain('password store');
  });
});
