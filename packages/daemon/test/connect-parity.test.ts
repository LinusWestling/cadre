import type { ConnectScope } from '@aieditor/shared';
import { expect, it, vi } from 'vitest';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { device, testContext } from './support/context.ts';

/** A Connect caller with limited access: the reviewed allowlist. */
const limited = { ...device, connect: new AbortController().signal };
/** A Connect caller with full access. */
const full = { ...device, connect: new AbortController().signal, connectScope: () => 'full' as const };

/** Device-accessible requests the reviewed Connect allowlist already permits. */
const allowedCalls = [
  ['session.cancel', { sessionId: 's' }],
  ['session.list', { repoId: 'r' }],
  ['git.status', { repoId: 'r' }],
  ['permission.list', { sessionId: 's' }],
  ['push.status', {}],
  ['devices.notificationPreferences.get', {}],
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

it('gives full access exactly what a self-managed device gets', async () => {
  const { router } = await testContext();
  for (const [method, params] of connectDeniedCalls) {
    const viaConnect = await router.dispatch(method, params, limited);
    expect(viaConnect, method).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'This phone has limited access. Use the computer for this.' },
    });
    const viaFull = await router.dispatch(method, params, full);
    const viaDevice = await router.dispatch(method, params, device);
    expect(viaFull, method).toEqual(viaDevice);
    expect(viaFull, method).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
  }
});

it('leaves the reviewed allowlist alone for limited access', async () => {
  const { router } = await testContext();
  for (const [method, params] of allowedCalls) {
    const viaConnect = await router.dispatch(method, params, limited);
    const viaDevice = await router.dispatch(method, params, device);
    expect(viaConnect, method).toEqual(viaDevice);
    expect(viaConnect, method).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
  }
});

it('keeps desktop-only methods closed in every scope', async () => {
  const { router } = await testContext();
  for (const [method, params] of desktopOnlyCalls) {
    // A limited caller is stopped by the Connect gate first; either way it never reaches the handler.
    expect(await router.dispatch(method, params, limited), method).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    for (const caller of [full, device]) {
      const out = await router.dispatch(method, params, caller);
      expect(out, method).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      if (!out.ok) expect(out.error.message).toContain('only available on the desktop');
    }
  }
});

it('reads the scope on every request, so access can change mid-socket', async () => {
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

it('refuses full access to a caller that is revoked, unpaired or not a device', async () => {
  const { router } = await testContext();
  const revoked = new AbortController();
  revoked.abort();
  const params = { sessionId: 's', mode: 'ask' };
  for (const caller of [
    { ...full, connect: revoked.signal },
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

it('prompts any session with full access, and only eligible ones with limited access', async () => {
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
    const send = (text: string, caller: typeof device = full) =>
      call('session.prompt', { sessionId: s.id, text }, caller);
    await sessions.setMode(s.id, 'yolo', { confirmYolo: true });
    // The Connect-only rules still bind a limited caller.
    for (const text of ['hello', '/task delete', 'hello\x1b[A'])
      expect(await send(text, limited)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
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

it('rechecks permission for a queued command when full access ends', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    let scope: ConnectScope = 'full';
    const caller = { ...full, connectScope: () => scope };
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
    expect(check?.()).toBe('full');
    scope = 'limited';
    expect(check?.()).toBe(false);
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});

it('stops a waiting message when the phone was removed, not when its connection ended', async () => {
  const { sessions, ctx, router, call } = await testContext();
  registerSessions(router, ctx, { newWorktree: async () => '' });
  try {
    const s = await sessions.create({
      repoId: 'r',
      cwd: ctx.config.dataDir,
      provider: 'codex',
      backend: 'codex-acp',
    });
    await sessions.setMode(s.id, 'ask');
    const prompt = vi.spyOn(ctx.sessions, 'prompt');
    const socket = new AbortController();
    for (const caller of [
      { ...limited, connect: socket.signal },
      { ...full, connect: socket.signal },
    ])
      expect(await call('session.prompt', { sessionId: s.id, text: 'hello' }, caller)).toMatchObject({
        ok: true,
      });
    socket.abort();
    const checks = prompt.mock.calls.map((c) => c[6]);
    expect(checks.map((check) => check?.())).toEqual([true, 'full']);
    ctx.auth.devices = { ...ctx.auth.devices, has: () => false };
    expect(checks.map((check) => check?.())).toEqual([false, false]);
  } finally {
    for (const stop of ctx.onStop) await stop();
  }
});
