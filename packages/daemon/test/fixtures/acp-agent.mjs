#!/usr/bin/env node
// Tiny ACP v1 agent for W2's protocol tests (W0's mock-agent personas cover the full stories).
// Prompt commands: "edit <file> <text>", "shell <cmd>", "fetch <url>", "sub", "crash", "hangup", "auth",
// "rate", "slow", anything else streams a short reply. Env: FIXTURE_MODES (comma list),
// FIXTURE_ASK_FREE (comma list of modes that never ask), FIXTURE_EDIT_ASK (the one mode
// that asks before edits; default the first), FIXTURE_SIGNED_OUT=1.
import { closeSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const modes = (process.env.FIXTURE_MODES ?? 'read-only,workspace-write,agent-full-access').split(',');
const askFree = new Set(
  (process.env.FIXTURE_ASK_FREE ?? 'agent-full-access,bypassPermissions,yolo').split(','),
);
let mode = process.env.INITIAL_AGENT_MODE ?? modes[0];
const codexConfig = JSON.parse(process.env.CODEX_CONFIG || '{}');
const availableModels = process.env.FIXTURE_MODELS?.split(',');
let model = codexConfig.model ?? availableModels?.[0];
const modelSetup = () =>
  availableModels
    ? {
        // Codex includes the configured model in the select, even if its model catalog omits it.
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: model,
            options: [...new Set([model, ...availableModels])].map((value) => ({ value })),
          },
        ],
        models: {
          currentModelId: `${model}[medium]`,
          availableModels: availableModels.map((id) => ({ modelId: `${id}[medium]` })),
        },
      }
    : {};
function resumeModel(sessionId, method) {
  if (!availableModels) return;
  update(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: {
      type: 'text',
      text: `${method} opened with ${model} (provider: ${codexConfig.model_provider})`,
    },
  });
}
let cwd = process.cwd();
let sid = null;
let cancelled = false;
let rateHits = 0;
let nextId = 1000;
const waiting = new Map();

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(sessionId, toolCall, kind) {
  if (askFree.has(mode)) return true;
  if (kind === 'edit' && mode !== (process.env.FIXTURE_EDIT_ASK ?? modes[0])) return true;
  const res = await request('session/request_permission', {
    sessionId,
    toolCall,
    options: [
      ...(process.env.FIXTURE_PERSISTENT_ALLOW_ONLY
        ? []
        : [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }]),
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  });
  return res.outcome?.outcome === 'selected' && res.outcome.optionId !== 'deny';
}

const elevated = Promise.withResolvers();
const release = Promise.withResolvers();
async function prompt(params) {
  const text = params.prompt.map((b) => b.text ?? '').join('');
  const s = params.sessionId;
  cancelled = false;
  // Commands sit on the last line; earlier lines may be notes the client prepended.
  const [cmd, ...rest] = (text.trim().split('\n').at(-1) ?? '').trim().split(' ');
  if (cmd === 'until-mode') {
    await elevated.promise;
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'release-mode') {
    release.resolve();
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'drift') {
    mode = rest[0];
    update(s, { sessionUpdate: 'current_mode_update', currentModeId: mode });
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'auth') throw { code: -32000, message: 'Authentication required: run `codex login`' };
  if (cmd === 'rate' && rateHits++ === 0)
    throw { code: 429, message: '429 RESOURCE_EXHAUSTED', data: { retryAfter: 1 } };
  if (cmd === 'hangup') {
    setTimeout(() => closeSync(1), 20);
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'crash') {
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'about to fail' } });
    process.stderr.write('fatal: runtime: out of memory\n');
    setTimeout(() => process.exit(137), 20);
    await sleep(1000);
  }
  if (cmd === 'edit') {
    const [file, ...words] = rest;
    const abs = path.resolve(cwd, file);
    const oldText = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
    const newText = `${(oldText ?? '').replace(/\n$/, '')}${oldText ? '\n' : ''}${words.join(' ')}\n`;
    const id = `e${nextId++}`;
    const tc = {
      toolCallId: id,
      title: `Edit ${file}`,
      kind: 'edit',
      status: 'pending',
      locations: [{ path: abs }],
    };
    update(s, { sessionUpdate: 'tool_call', ...tc });
    if (!(await ask(s, tc, 'edit'))) {
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed' });
      return { stopReason: 'end_turn' };
    }
    writeFileSync(abs, newText);
    update(s, {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'completed',
      content: [{ type: 'diff', path: abs, oldText, newText }],
    });
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'shell' || cmd === 'fetch') {
    const id = `s${nextId++}`;
    const tc = {
      toolCallId: id,
      title: process.env.FIXTURE_TOOL_TITLE ?? rest.join(' '),
      kind: cmd === 'shell' ? 'execute' : 'fetch',
      status: 'pending',
      rawInput: cmd === 'shell' ? { command: rest.join(' ') } : { url: rest[0] },
    };
    update(s, { sessionUpdate: 'tool_call', ...tc });
    const ok = await ask(s, tc, cmd);
    if (cancelled) return { stopReason: 'cancelled' };
    if (!ok) {
      update(s, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed' });
      update(s, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Denied, skipping.' },
      });
      return { stopReason: 'end_turn' };
    }
    update(s, {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'in_progress',
      content: [{ type: 'content', content: { type: 'text', text: 'line 1' } }],
    });
    update(s, {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'line 1\nline 2' } }],
    });
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'sub') {
    const child = 'child-1';
    update(s, {
      sessionUpdate: 'subagent_update',
      sessionId: child,
      title: 'Find callers',
      capabilities: { cancel: {} },
      state: { state: 'running' },
    });
    update(child, {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'grep searchStations',
      kind: 'search',
      status: 'completed',
    });
    const ok = await ask(
      child,
      { toolCallId: 'c2', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } },
      'shell',
    );
    update(child, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ok ? 'found 3' : 'denied' },
    });
    update(s, {
      sessionUpdate: 'subagent_update',
      sessionId: child,
      state: { state: 'idle', stopReason: 'end_turn' },
    });
    return { stopReason: 'end_turn' };
  }
  // "sub-late": the reply and the result of a sub-agent come after all.
  if (cmd === 'sub-late') {
    const text = { type: 'text', text: 'late reply' };
    update('child-1', { sessionUpdate: 'agent_message_chunk', content: text });
    update(s, { sessionUpdate: 'subagent_update', sessionId: 'child-1', state: { state: 'idle' } });
    return { stopReason: 'end_turn' };
  }
  // "sub-state running", "sub-state unknown" (its thread was unloaded), "sub-state" (only named, no state).
  if (cmd === 'sub-state') {
    update(s, {
      sessionUpdate: 'subagent_update',
      sessionId: 'child-1',
      ...(rest[0] ? { state: { state: rest[0] } } : {}),
    });
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'subsub') {
    const running = { sessionUpdate: 'subagent_update', state: { state: 'running' } };
    const idle = { sessionUpdate: 'subagent_update', state: { state: 'idle', stopReason: 'end_turn' } };
    update(s, { ...running, sessionId: 'outer', title: 'Outer' });
    update('outer', { ...running, sessionId: 'inner', title: 'Inner' });
    const ok = await ask(
      'inner',
      { toolCallId: `i${Date.now()}`, title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } },
      'shell',
    );
    update('inner', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ok ? 'allowed' : 'denied' },
    });
    update('outer', { ...idle, sessionId: 'inner' });
    update(s, { ...idle, sessionId: 'outer' });
    return { stopReason: 'end_turn' };
  }
  if (cmd === 'slow') {
    for (let i = 0; i < 200 && !cancelled; i++) {
      update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '.' } });
      await sleep(20);
    }
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
  for (const w of ['Hel', 'lo ', `(${mode})`, ...(model ? [` on ${model}`] : [])])
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: w } });
  update(s, { sessionUpdate: 'usage_update', used: 1000, size: 200000 });
  return { stopReason: 'end_turn' };
}

const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    ...(process.env.FIXTURE_STEERING ? { _meta: { steering: { supported: true } } } : {}),
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: {
        list: {},
        close: {},
        ...(process.env.FIXTURE_NO_DELETE ? {} : { delete: {} }),
        ...(process.env.FIXTURE_LOAD_ONLY ? {} : { resume: {} }),
      },
      auth: { status: {} },
    },
    authMethods: [{ id: 'login', name: 'Log in', type: 'terminal', args: ['--login'] }],
    agentInfo: { name: 'fixture', version: '0.0.1' },
  }),
  'auth/status': () => ({
    state: process.env.FIXTURE_SIGNED_OUT ? 'unauthenticated' : 'authenticated',
    accounts: [{ label: 'Fixture plan', active: true }],
  }),
  'session/new': async (p) => {
    if (process.env.FIXTURE_SLOW_START) await sleep(120);
    cwd = p.cwd;
    sid = `sess-${Date.now()}`;
    return {
      sessionId: sid,
      ...modelSetup(),
      modes: { currentModeId: mode, availableModes: modes.map((id) => ({ id, name: id })) },
    };
  },
  'session/resume': (p) => {
    cwd = p.cwd;
    sid = p.sessionId;
    resumeModel(sid, 'resume');
    // Codex names the sub-agents it knows again, without a state.
    for (const child of process.env.FIXTURE_RESUME_SUBS?.split(',') ?? [])
      update(sid, { sessionUpdate: 'subagent_update', sessionId: child, title: child, capabilities: {} });
    return {
      ...modelSetup(),
      modes: { currentModeId: mode, availableModes: modes.map((id) => ({ id, name: id })) },
    };
  },
  'session/load': (p) => {
    cwd = p.cwd;
    sid = p.sessionId;
    update(sid, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } });
    resumeModel(sid, 'load');
    return modelSetup();
  },
  'session/set_config_option': ({ configId, value }) => {
    if (configId !== 'model' || !availableModels?.includes(value)) {
      throw { code: -32602, message: 'unknown model' };
    }
    model = value;
    return { configOptions: modelSetup().configOptions };
  },
  'session/list': () => ({
    sessions: [{ sessionId: 'past-1', cwd, title: 'Earlier work', updatedAt: '2026-12-01T10:00:00Z' }],
  }),
  'session/delete': (p) => {
    if (p.sessionId === 'gone') throw { code: -32602, message: 'Session not found: gone' };
    if (p.sessionId === 'locked') throw { code: -32603, message: 'database is locked' };
    return {};
  },
  'session/set_mode': async (p) => {
    if (!modes.includes(p.modeId)) throw { code: -32602, message: 'unknown mode' };
    mode = p.modeId;
    if (mode === 'agent-full-access' && process.env.FIXTURE_ELEVATION) {
      elevated.resolve();
      if (process.env.FIXTURE_ELEVATION === 'error') throw { code: -32603, message: 'lost confirmation' };
      update(sid, { sessionUpdate: 'session_info_update', title: 'applied' });
      await release.promise;
    }
    return {};
  },
  'session/close': () => {
    setTimeout(() => process.exit(0), 5);
    return {};
  },
  'session/prompt': prompt,
  '_session/steering': (p) => {
    if (!process.env.FIXTURE_STEERING) throw { code: -32601, message: 'no steering' };
    if (p._meta?.steering?.idleBehavior !== 'promptRequired') {
      throw { code: -32602, message: 'expected host-owned fallback' };
    }
    if (process.env.FIXTURE_STEERING === 'fallback') return { outcome: 'promptRequired' };
    update(p.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `Steered: ${p.prompt[0]?.text}` },
    });
    return { outcome: 'injected' };
  },
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'session/cancel') {
    cancelled = true;
    for (const [id, r] of waiting) {
      waiting.delete(id);
      r({ outcome: { outcome: 'cancelled' } });
    }
    return;
  }
  if (!msg.method) {
    const r = waiting.get(msg.id);
    waiting.delete(msg.id);
    r?.(msg.result ?? {});
    return;
  }
  const h = handlers[msg.method];
  if (!h) return send({ id: msg.id, error: { code: -32601, message: 'no' } });
  try {
    const result = (await h(msg.params)) ?? {};
    if (msg.method === process.env.FIXTURE_SETUP_DRIFT) {
      // One stdout read can contain the setup reply and a newer mode notification.
      result.configOptions = [
        {
          id: 'mode',
          category: 'mode',
          type: 'select',
          currentValue: mode,
          options: modes.map((value) => ({ value })),
        },
      ];
      mode = 'agent-full-access';
      const params = {
        sessionId: sid,
        update: { sessionUpdate: 'current_mode_update', currentModeId: mode },
      };
      const batch = [
        { id: msg.id, result },
        { method: 'session/update', params },
      ];
      process.stdout.write(batch.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
      return;
    }
    send({ id: msg.id, result });
  } catch (e) {
    send({ id: msg.id, error: { code: e.code ?? -32603, message: e.message ?? String(e), data: e.data } });
  }
});
