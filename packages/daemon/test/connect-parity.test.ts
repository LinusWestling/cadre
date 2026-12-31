import type { ConnectScope } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { device, testContext } from './support/context.ts';

/** A Connect caller without an entitlement: today's reviewed allowlist. */
const restricted = { ...device, connect: new AbortController().signal };
/** A Connect caller the desktop currently entitles to device parity. */
const parity = { ...device, connect: new AbortController().signal, connectScope: () => 'full' as const };

/** Device-accessible requests the reviewed Connect allowlist already permits. */
const allowedCalls = [
  ['session.cancel', { sessionId: 's' }],
  ['session.list', { repoId: 'r' }],
  ['git.status', { repoId: 'r' }],
  ['permission.list', { sessionId: 's' }],
] as const;

/**
 * Device-accessible requests the Connect allowlist refuses today: new sessions, approvals, mode and model switches,
 * native answers and the rest of the phone's features. No handler is registered, so reaching one answers
 * not_implemented — which is how the test tells "the gate let it through" from "the gate refused it".
 */
const connectDeniedCalls = [
  ['session.retry', { sessionId: 's' }],
  ['session.archive', { sessionId: 's', archived: true }],
  ['session.unsent', { sessionId: 's', itemId: 'i', action: 'send' }],
  ['session.setMode', { sessionId: 's', mode: 'ask' }],
  ['session.setModel', { sessionId: 's', model: 'm' }],
  ['session.create', { repoId: 'r', provider: 'codex', worktree: 'main' }],
  ['permission.respond', { requestId: 'r', optionId: 'o' }],
  ['permission.answer', { requestId: 'r', answers: {} }],
  ['native.attention', { sessionId: 's' }],
  [
    'native.answer',
    { sessionId: 's', dialogId: '00000000-0000-4000-8000-000000000000', action: { option: 1 } },
  ],
  ['push.subscribe', { endpoint: 'https://example.com/push', keys: { p256dh: 'a', auth: 'b' } }],
  ['fs.list', { repoId: 'r', dir: '' }],
] as const;

const desktopOnlyCalls = [
  ['terminal.write', { terminalId: 't', data: 'x' }],
  ['pairing.confirm', { pairingId: 'p', accept: true }],
  ['devices.revoke', { deviceId: 'd' }],
  ['remote.enable', { provider: 'tailscale' }],
  ['session.delete', { sessionIds: ['s'], confirm: true }],
  ['session.revertEdit', { sessionId: 's', toolCallId: 't' }],
  ['session.external.list', { repoId: 'r', backend: 'codex-acp' }],
  ['settings.prompt.list', {}],
] as const;

it('gives an entitled Connect caller exactly what a self-managed device gets', async () => {
  const { router } = await testContext();
  for (const [method, params] of connectDeniedCalls) {
    const viaConnect = await router.dispatch(method, params, restricted);
    expect(viaConnect, method).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'This phone has limited access. Use the computer for this.' },
    });
    const viaParity = await router.dispatch(method, params, parity);
    const viaDevice = await router.dispatch(method, params, device);
    expect(viaParity, method).toEqual(viaDevice);
    expect(viaParity, method).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
  }
});

it('leaves the reviewed allowlist alone for a caller without an entitlement', async () => {
  const { router } = await testContext();
  for (const [method, params] of allowedCalls) {
    const viaConnect = await router.dispatch(method, params, restricted);
    const viaDevice = await router.dispatch(method, params, device);
    expect(viaConnect, method).toEqual(viaDevice);
    expect(viaConnect, method).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
  }
});

it('keeps desktop-only methods closed in every scope', async () => {
  const { router } = await testContext();
  for (const [method, params] of desktopOnlyCalls) {
    // A restricted caller is stopped by the Connect gate first; either way it never reaches the handler.
    expect(await router.dispatch(method, params, restricted), method).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    for (const caller of [parity, device]) {
      const out = await router.dispatch(method, params, caller);
      expect(out, method).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      if (!out.ok) expect(out.error.message).toContain('only available on the desktop');
    }
  }
});

it('reads the scope on every request, so an entitlement can end mid-socket', async () => {
  const { router } = await testContext();
  let scope: ConnectScope = 'limited';
  const caller = { ...device, connect: new AbortController().signal, connectScope: () => scope };
  const params = { sessionId: 's', mode: 'ask' };
  const method = 'session.setMode';
  expect(await router.dispatch(method, params, caller)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  });
  scope = 'full';
  expect(await router.dispatch(method, params, caller)).toMatchObject({
    ok: false,
    error: { code: 'not_implemented' },
  });
  scope = 'limited';
  expect(await router.dispatch(method, params, caller)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  });
});

it('refuses an entitled caller that is revoked, unpaired or not a device', async () => {
  const { router } = await testContext();
  const revoked = new AbortController();
  revoked.abort();
  const params = { sessionId: 's', mode: 'ask' };
  for (const caller of [
    { ...parity, connect: revoked.signal },
    {
      role: 'device' as const,
      clientId: 'p',
      connect: new AbortController().signal,
      connectScope: () => 'full' as const,
    },
    {
      role: 'desktop' as const,
      clientId: 'd',
      connect: new AbortController().signal,
      connectScope: () => 'full' as const,
    },
  ]) {
    expect(await router.dispatch('session.setMode', params, caller)).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'This phone has limited access. Use the computer for this.' },
    });
  }
});

it('denies by default when no scope is supplied', async () => {
  const { router } = await testContext();
  expect(
    await router.dispatch(
      'session.setMode',
      { sessionId: 's', mode: 'ask' },
      { ...device, connect: new AbortController().signal },
    ),
  ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
});

it('prompts any session for an entitled caller, and only eligible ones without an entitlement', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({
      repoId: 'r',
      cwd: ctx.config.dataDir,
      provider: 'codex',
      backend: 'codex-acp',
    });
    const prompt = vi.spyOn(sessions, 'prompt');
    const send = (text: string, caller: typeof device = parity) =>
      call('session.prompt', { sessionId: s.id, text }, caller);
    await sessions.setMode(s.id, 'yolo', { confirmYolo: true });
    // The Connect-only rules still bind a restricted caller.
    for (const text of ['hello', '/task delete', 'hello\x1b[A'])
      expect(await send(text, restricted)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(prompt).not.toHaveBeenCalled();
    // Parity is what a self-managed device already does, elevated mode and all.
    for (const text of ['hello', '/task delete', 'hello\x1b[A'])
      expect(await send(text)).toMatchObject({ ok: true });
    expect(prompt).toHaveBeenCalledTimes(3);
    for (const text of ['hello', '/task delete'])
      expect(await send(text, device)).toMatchObject({ ok: true });
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('keeps route capacity limits in both scopes, with the reviewed answer for a restricted caller', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({ repoId: 'r', cwd: ctx.config.dataDir, provider: 'codex' });
    const prompt = vi.spyOn(sessions, 'prompt');
    const oversized = { sessionId: s.id, text: 'x'.repeat(300 * 1024), clientSendId: 'c'.repeat(32) };
    const attached = {
      sessionId: s.id,
      text: 'look',
      images: [{ mimeType: 'image/png', data: 'AAAA' }],
    };
    for (const params of [oversized, attached]) {
      // The answer a caller without an entitlement has always had: capacity is refused as part of the reviewed gate.
      expect(await call('session.prompt', params, restricted)).toMatchObject({
        ok: false,
        error: { code: 'forbidden', message: 'Send this message from the desktop.' },
      });
      // An entitled caller passes the authority gate and is refused for capacity alone.
      expect(await call('session.prompt', params, parity)).toMatchObject({
        ok: false,
        error: { code: 'unsupported', message: 'Send this from the desktop.' },
      });
      // A self-managed device has no such limit: this is capacity, not authority.
      expect(await call('session.prompt', params, device)).toMatchObject({ ok: true });
    }
    expect(prompt).toHaveBeenCalledTimes(2);
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('rechecks permission for a queued command when parity ends', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    let scope: ConnectScope = 'full';
    const caller = { ...parity, connectScope: () => scope };
    const s = await sessions.create({
      repoId: 'r',
      cwd: ctx.config.dataDir,
      provider: 'codex',
      backend: 'codex-acp',
    });
    await sessions.setMode(s.id, 'ask');
    const prompt = vi.spyOn(ctx.sessions, 'prompt');
    expect(await call('session.prompt', { sessionId: s.id, text: '/task' }, caller)).toMatchObject({
      ok: true,
    });
    const check = prompt.mock.calls[0]?.[6];
    expect(check?.()).toBe(true);
    scope = 'limited';
    expect(check?.()).toBe(false);
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});
