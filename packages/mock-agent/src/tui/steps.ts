/**
 * Scenario steps as Claude Code shows them: text and thinking, Read/Grep/Edit/Write/Bash/WebFetch
 * tool calls, AskUserQuestion, Agent sub-agents, hub MCP calls, API failures, and plan mode's
 * ExitPlanMode. Owns what only steps change: hub connections and saved results, the expired-login
 * flag and the lines-added/removed counters.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { applyEdit, deleteFile, OutsideCwdError, readText } from '../files.ts';
import type { Action } from '../personas.ts';
import { fillArgs, hubBranch, hubFollowUp, savedResult } from '../scenario/hub.ts';
import { type McpCallResult, McpClient, type McpServerSpec } from '../scenario/mcpClient.ts';
import { editsOutside, isMutating, readsOutside } from '../scenario/policy.ts';
import { applyUsageStep } from '../scenario/usage.ts';
import type { Step } from '../scenarios.ts';
import { planDialog } from './dialog.ts';
import { Interrupted, MODEL, type SubagentCtx, type TuiHost, TurnFailed, toolUseId } from './host.ts';
import { sgr } from './screen.ts';
import type { ToolCalls } from './toolCall.ts';
import { MOCK_CLAUDE_VERSION } from './transcript.ts';

export class ScenarioSteps {
  readonly #host: TuiHost;
  readonly #tools: ToolCalls;
  readonly #mcp: McpServerSpec[];
  #mcpClients = new Map<string, McpClient>();
  #hubSaved: Record<string, unknown> = {};
  #authFailed = false;
  linesAdded = 0;
  linesRemoved = 0;

  constructor(host: TuiHost, tools: ToolCalls, mcp: McpServerSpec[]) {
    this.#host = host;
    this.#tools = tools;
    this.#mcp = mcp;
  }

  close(): void {
    for (const c of this.#mcpClients.values()) c.close();
  }

  /** A turn's steps; in plan mode the mutating tail waits for ExitPlanMode. Returns the last reply. */
  async run(steps: Step[], signal: AbortSignal): Promise<string> {
    let last = '';
    const held: Step[] = [];
    for (const step of steps) {
      // Once something is held, everything after it waits too: later text describes its results.
      if (this.#host.mode === 'plan' && (held.length > 0 || isMutating(step))) {
        held.push(step);
        continue;
      }
      const out = await this.step(step, signal);
      if (out) last = out;
    }
    if (held.length) {
      const go = await this.#planApproval(steps, signal);
      if (go) for (const step of held) last = (await this.step(step, signal)) ?? last;
    }
    return last;
  }

  async #planApproval(steps: Step[], signal: AbortSignal): Promise<boolean> {
    const h = this.#host;
    const planStep = steps.find((s): s is Extract<Step, { type: 'plan' }> => s.type === 'plan');
    const plan = planStep
      ? planStep.entries.map((e, i) => `${i + 1}. ${e.content}`).join('\n')
      : 'Make the changes described above.';
    const input = { plan };
    const id = toolUseId();
    h.transcript.toolUse(id, 'ExitPlanMode', input, MODEL.id);
    await h.hooks.fire(
      'PreToolUse',
      { ...h.common(), tool_name: 'ExitPlanMode', tool_input: input, tool_use_id: id },
      { target: 'ExitPlanMode' },
    );
    const choice = await this.#tools.permission('ExitPlanMode', input, planDialog(plan), signal, true);
    const ok = choice === 'allow' || choice === 'always';
    if (ok) h.mode = choice === 'always' ? 'acceptEdits' : 'default';
    h.transcript.toolResult(id, ok ? 'User approved the plan' : 'User rejected the plan', { plan });
    await h.hooks.fire(
      'PostToolUse',
      {
        ...h.common(),
        tool_name: 'ExitPlanMode',
        tool_input: input,
        tool_use_id: id,
        tool_response: { plan, approved: ok },
        duration_ms: 0,
      },
      { target: 'ExitPlanMode' },
    );
    h.refreshStatus();
    return ok;
  }

  async step(step: Step, signal: AbortSignal, agent?: SubagentCtx): Promise<string | undefined> {
    const h = this.#host;
    const indent = agent ? '    ' : '';
    switch (step.type) {
      case 'text': {
        h.spin('Writing…');
        await h.sleep(Math.min(1500, step.text.length * 12), signal);
        const [first, ...rest] = step.text.replace(/^\n+|\n+$/g, '').split('\n');
        h.print(`${indent}${sgr.cyan('⏺')} ${first}`, ...rest.map((l) => `${indent}  ${l}`), '');
        (agent?.t ?? h.transcript).assistantText(step.text, MODEL.id, {
          input_tokens: 1200,
          output_tokens: Math.ceil(step.text.length / 4),
        });
        return step.text;
      }
      case 'thought':
        h.spin('Thinking…');
        await h.sleep(900, signal);
        h.print(`${indent}${sgr.dim('✻ Thought for 1s (ctrl+o to show thinking)')}`, '');
        return;
      case 'pause':
        await h.sleep(step.ms, signal);
        return;
      case 'plan':
        h.print(
          `${indent}${sgr.cyan('⏺')} ${sgr.bold('Update Todos')}`,
          ...step.entries.map((e) => `${indent}  ⎿  ${e.status === 'completed' ? '☒' : '☐'} ${e.content}`),
          '',
        );
        return;
      case 'usage':
        applyUsageStep(h.usage, step);
        h.refreshStatus();
        return;
      case 'read': {
        const outside = readsOutside(step);
        const file = path.isAbsolute(step.path) ? step.path : path.join(h.cwd, step.path);
        await this.#tools.run(
          'Read',
          { file_path: file },
          step.path,
          { kind: 'read', outsideRepo: outside },
          signal,
          agent,
          async () => {
            if (outside) return { ok: true, text: `(outside the checkout: ${step.path})` };
            const t = readText(h.cwd, step.path);
            if (t === null) return { ok: false, text: `File does not exist.` };
            return { ok: true, text: `Read ${t.split('\n').length} lines` };
          },
        );
        return;
      }
      case 'search':
        await this.#tools.run(
          'Grep',
          { pattern: step.query, path: h.cwd },
          `pattern: "${step.query}"`,
          { kind: 'search' },
          signal,
          agent,
          async () => ({ ok: true, text: step.result ?? 'Found 3 files' }),
        );
        return;
      case 'edit':
        return this.#edit(step, signal, agent);
      case 'delete':
        await this.#tools.run(
          'Bash',
          { command: `rm ${step.path}`, description: `Delete ${step.path}` },
          `rm ${step.path}`,
          { kind: 'delete' },
          signal,
          agent,
          async () => {
            const r = deleteFile(h.cwd, step.path);
            return {
              ok: r.oldText !== null,
              text: r.oldText === null ? `rm: ${step.path}: No such file` : '(No content)',
            };
          },
        );
        return;
      case 'execute':
        return this.#execute(step, signal, agent);
      case 'fetch':
        await this.#tools.run(
          'WebFetch',
          { url: step.url, prompt: 'Summarise the page' },
          step.url,
          { kind: 'fetch', network: true },
          signal,
          agent,
          async () => ({ ok: true, text: step.result ?? `Received ${step.url}` }),
        );
        return;
      case 'question':
        return this.#question(step, signal, agent);
      case 'subagent':
        return this.#subagent(step, signal);
      case 'hub':
        if (!(step.once && this.#authFailed)) await this.#hub(step, signal, agent);
        return;
      case 'fail':
        return this.#fail(step, signal);
    }
  }

  async #edit(
    step: Extract<Step, { type: 'edit' }>,
    signal: AbortSignal,
    agent?: SubagentCtx,
  ): Promise<undefined> {
    const cwd = this.#host.cwd;
    const exists = existsSync(path.join(cwd, step.path));
    const name = step.content !== undefined || !exists ? 'Write' : 'Edit';
    const input =
      name === 'Write'
        ? { file_path: path.join(cwd, step.path), content: step.content ?? step.replace ?? '' }
        : {
            file_path: path.join(cwd, step.path),
            old_string: step.find ?? '',
            new_string: step.replace ?? '',
          };
    await this.#tools.run(
      name,
      input,
      step.path,
      { kind: 'edit', outsideRepo: editsOutside(cwd, step) },
      signal,
      agent,
      async () => {
        try {
          const r = applyEdit(cwd, step.path, step);
          this.linesAdded += r.additions;
          this.linesRemoved += r.deletions;
          return {
            ok: true,
            text: `Updated ${step.path} with ${r.additions} addition${r.additions === 1 ? '' : 's'} and ${r.deletions} removal${r.deletions === 1 ? '' : 's'}`,
            structured: { filePath: r.abs, additions: r.additions, deletions: r.deletions },
          };
        } catch (e) {
          if (e instanceof OutsideCwdError)
            return { ok: false, text: `Refused: ${step.path} is outside the checkout.` };
          throw e;
        }
      },
    );
    return;
  }

  async #execute(
    step: Extract<Step, { type: 'execute' }>,
    signal: AbortSignal,
    agent?: SubagentCtx,
  ): Promise<undefined> {
    const h = this.#host;
    const action: Action = { kind: 'execute', command: step.command };
    if (step.network !== undefined) action.network = step.network;
    if (step.outsideRepo !== undefined) action.outsideRepo = step.outsideRepo;
    await this.#tools.run(
      'Bash',
      { command: step.command, description: `Run ${step.command}` },
      step.command,
      action,
      signal,
      agent,
      async () => {
        h.spin(`Running ${step.command}…`);
        await h.sleep(step.durationMs ?? 600, signal);
        const out = (step.output ?? []).filter((l) => l !== '');
        const shown = out.slice(-5);
        const more = out.length - shown.length;
        const text = [...shown, ...(more > 0 ? [`… +${more} lines`] : [])].join('\n') || '(No content)';
        const code = step.exitCode ?? 0;
        return {
          ok: code === 0,
          text: code === 0 ? text : `Error: Exit code ${code}\n${text}`,
          structured: { stdout: out.join('\n'), exitCode: code },
        };
      },
    );
    return;
  }

  /**
   * AskUserQuestion like Claude Code 2.1: the dialog and the PermissionRequest hook race. A hook
   * allow carries the answers in `updatedInput.answers` (question → label); a hook deny skips them.
   */
  async #question(step: Extract<Step, { type: 'question' }>, signal: AbortSignal, agent?: SubagentCtx) {
    const h = this.#host;
    const input = {
      questions: [
        {
          question: step.question,
          header: step.header ?? 'Question',
          options: step.options.map((label, i) => ({
            label,
            description: step.descriptions?.[i] ?? `Use ${label}.`,
          })),
          multiSelect: step.multiSelect === true,
        },
      ],
    };
    const id = toolUseId();
    (agent?.t ?? h.transcript).toolUse(id, 'AskUserQuestion', input, MODEL.id);
    await h.hooks.fire(
      'PreToolUse',
      { ...h.common(), tool_name: 'AskUserQuestion', tool_input: input, tool_use_id: id },
      { target: 'AskUserQuestion' },
    );
    const hookAbort = new AbortController();
    const hook = h.hooks
      .fire(
        'PermissionRequest',
        { ...h.common(), tool_name: 'AskUserQuestion', tool_input: input },
        { target: 'AskUserQuestion', signal: hookAbort.signal },
      )
      .then((rs) => {
        for (const r of rs) {
          const d = (
            r.output?.hookSpecificOutput as
              | { decision?: { behavior?: string; updatedInput?: { answers?: Record<string, string> } } }
              | undefined
          )?.decision;
          if (d?.behavior === 'deny') return { deny: true as const };
          const answer = d?.updatedInput?.answers?.[step.question];
          if (d?.behavior === 'allow' && typeof answer === 'string') return { answer };
        }
        return null;
      });
    let dialogDone = false;
    const terminal = h
      .ask({
        kind: 'question',
        lines: [sgr.bold(step.question), ''],
        options: [...step.options, 'Type something.'],
        approving: step.options.map((_, i) => i),
      })
      .then((c) => {
        dialogDone = true;
        return c;
      });
    const onAbort = () => h.cancelDialog();
    signal.addEventListener('abort', onAbort, { once: true });
    const winner = await Promise.race([
      terminal.then((c) => ({ from: 'terminal' as const, c })),
      hook.then((r) => (r ? { from: 'hook' as const, r } : new Promise<never>(() => {}))),
    ]);
    signal.removeEventListener('abort', onAbort);
    let answer: string;
    if (winner.from === 'hook') {
      if (!dialogDone) h.dropDialog();
      if ('deny' in winner.r) {
        h.print(`${sgr.cyan('⏺')} ${sgr.bold('User declined to answer questions')}`, '');
        (agent?.t ?? h.transcript).toolResult(
          id,
          'User declined to answer questions',
          'User declined to answer questions',
        );
        await h.hooks.fire(
          'PostToolUseFailure',
          {
            ...h.common(),
            tool_name: 'AskUserQuestion',
            tool_input: input,
            tool_use_id: id,
            error: 'User declined to answer questions',
          },
          { target: 'AskUserQuestion' },
        );
        h.render();
        return 'declined';
      }
      answer = winner.r.answer;
    } else {
      hookAbort.abort();
      if (winner.c < 0) throw new Interrupted();
      answer = step.options[winner.c] ?? '(typed answer)';
    }
    h.render();
    const answers = { [step.question]: answer };
    h.print(
      `${sgr.cyan('⏺')} ${sgr.bold('User answered Claude’s questions:')}`,
      `  ⎿  · ${step.question} → ${answer}`,
      '',
    );
    (agent?.t ?? h.transcript).toolResult(id, answer, { answers });
    await h.hooks.fire(
      'PostToolUse',
      {
        ...h.common(),
        tool_name: 'AskUserQuestion',
        tool_input: { ...input, answers },
        tool_use_id: id,
        tool_response: { ...input, answers },
        duration_ms: 0,
      },
      { target: 'AskUserQuestion' },
    );
    return answer;
  }

  async #subagent(step: Extract<Step, { type: 'subagent' }>, signal: AbortSignal): Promise<string> {
    const h = this.#host;
    const agentId = randomUUID().slice(0, 8);
    const agentType = 'general-purpose';
    const input = {
      description: step.title,
      prompt: step.description ?? step.title,
      subagent_type: agentType,
    };
    const id = toolUseId();
    h.transcript.toolUse(id, 'Agent', input, MODEL.id);
    await h.hooks.fire(
      'PreToolUse',
      { ...h.common(), tool_name: 'Agent', tool_input: input, tool_use_id: id },
      { target: 'Agent' },
    );
    h.print(`${sgr.cyan('⏺')} ${sgr.bold('Agent')}(${step.title})`);
    const sub = h.transcript.subagent(agentId, {
      agentType,
      description: step.title,
      toolUseId: id,
      spawnDepth: 1,
      finished: false,
    });
    await h.hooks.fire(
      'SubagentStart',
      { ...h.common(), agent_id: agentId, agent_type: agentType },
      { target: agentType },
    );
    const agent = { id: agentId, type: agentType, t: sub };
    let last = step.result ?? '';
    for (const s of step.steps) last = (await this.step(s, signal, agent)) ?? last;
    const result = step.result ?? last;
    h.print(`  ⎿  ${sgr.dim('Done')} ${result.split('\n')[0] ?? ''}`, '');
    await h.hooks.fire(
      'SubagentStop',
      {
        ...h.common(),
        agent_id: agentId,
        agent_type: agentType,
        agent_transcript_path: sub.path,
        last_assistant_message: result,
        stop_hook_active: false,
        background_tasks: [],
      },
      { target: agentType },
    );
    h.transcript.toolResult(id, result, {
      status: 'completed',
      content: [{ type: 'text', text: result }],
    });
    await h.hooks.fire(
      'PostToolUse',
      {
        ...h.common(),
        tool_name: 'Agent',
        tool_input: input,
        tool_use_id: id,
        tool_response: { status: 'completed', content: [{ type: 'text', text: result }] },
        duration_ms: 0,
      },
      { target: 'Agent' },
    );
    return result;
  }

  #mcpClient(): { name: string; client: McpClient } | null {
    const spec = this.#mcp.find((s) => /hub/.test(s.name)) ?? this.#mcp[0];
    if (!spec) return null;
    let c = this.#mcpClients.get(spec.name);
    if (!c) {
      c = new McpClient(spec, this.#host.cwd, { name: 'claude-code', version: MOCK_CLAUDE_VERSION });
      this.#mcpClients.set(spec.name, c);
    }
    return { name: spec.name, client: c };
  }

  async #hub(step: Extract<Step, { type: 'hub' }>, signal: AbortSignal, agent?: SubagentCtx): Promise<void> {
    const conn = this.#mcpClient();
    if (!conn) {
      await this.#tools.run(
        `mcp__hub__${step.tool}`,
        step.args,
        step.title ?? step.tool,
        { kind: 'mcp', tool: step.tool },
        signal,
        agent,
        async () => ({
          ok: false,
          text: step.offline ?? 'Error: No such tool available: the hub MCP server is not connected.',
        }),
      );
      return;
    }
    let tool = step.tool;
    let args = fillArgs(step.args, this.#hubSaved) as Record<string, unknown>;
    let last: McpCallResult | undefined;
    for (let round = 0; round < 40; round++) {
      let result: McpCallResult | undefined;
      const res = await this.#tools.run(
        `mcp__${conn.name}__${tool}`,
        args,
        `${conn.name} - ${tool}`,
        { kind: 'mcp', tool },
        signal,
        agent,
        async () => {
          const call = conn.client.call(tool, args);
          let onAbort: () => void = () => {};
          const interrupted = new Promise<never>((_, reject) => {
            onAbort = () => reject(new Interrupted());
          });
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            result = await Promise.race([call, interrupted]);
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
          return {
            ok: !result.isError,
            text: result.text || JSON.stringify(result.data),
            structured: result.data,
          };
        },
      );
      if (!result) break;
      last = result;
      if (!res?.ok || !step.follow) break;
      const next = hubFollowUp(tool, args, result);
      if (!next) break;
      tool = next.tool;
      args = next.args;
    }
    if (step.save && last?.data !== undefined) this.#hubSaved[step.save] = savedResult(last.data);
    const branch = hubBranch(step, last);
    if (branch) for (const s of branch) await this.step(s, signal, agent);
  }

  async #fail(step: Extract<Step, { type: 'fail' }>, signal: AbortSignal): Promise<undefined> {
    const h = this.#host;
    switch (step.kind) {
      case 'crash':
        h.io.stderr.write(`${step.message ?? 'Error: worker exited unexpectedly'}\n`);
        h.io.stdout.write('\x1b[?2004l');
        h.io.exit(1);
        await new Promise(() => {});
        return;
      case 'auth':
        // `once`: after /login the same prompt goes through.
        if (step.once && this.#authFailed) return;
        this.#authFailed = true;
        h.print(sgr.red(step.message ?? 'API Error: 401 · OAuth token has expired. Please run /login'), '');
        throw new TurnFailed('authentication_failed');
      case 'rate': {
        const sec = step.retryAfterSec ?? 20;
        h.print(
          sgr.yellow(`  ⎿  API Error (429 Too Many Requests) · Retrying in ${sec} seconds… (attempt 1/10)`),
        );
        await h.sleep(sec * 1000, signal);
        return;
      }
      case 'usage-limit': {
        const at = Date.now() + (step.resetsInMin ?? 95) * 60_000;
        h.usage.sessionPct = 100;
        h.usage.sessionResetsAt = at;
        h.refreshStatus();
        const clock = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        h.print(
          sgr.red(step.message ?? `Claude usage limit reached. Your limit will reset at ${clock}.`),
          '',
        );
        throw new TurnFailed('rate_limit');
      }
      case 'quota':
        h.print(sgr.red(step.message ?? 'Credit balance is too low'), '');
        throw new TurnFailed('billing_error');
    }
  }
}
