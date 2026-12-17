/**
 * `mock-agent claude-tui`: a fake interactive `claude` for the PTY (ARCHITECTURE §7.2).
 *
 * Accepts the daemon's flags (`--session-id`, `--settings`, `--mcp-config`, `--permission-mode`,
 * `--resume`, `--model`, `-- <prompt>`), draws a Claude Code 2.x-like screen, fires the documented
 * hooks, writes a transcript, runs the status line command, and calls hub tools over MCP.
 *
 * It reproduces the research's dangerous input behaviours (paste + Enter approves an open dialog,
 * leading `!` runs shell, leading `/` runs a command, draft + paste merge, plain keystrokes are cut)
 * without doing anything for real: each one is appended to the gate-violation log `$MOCK_LOG`.
 * Text typed key by key (the user in the terminal drawer) is never a violation; pasted text is
 * what the daemon sends, so that is what the log is about.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { personaFor } from '../personas.ts';
import { initialUsage, type UsageState } from '../scenario/usage.ts';
import { pickScenario } from '../scenarios.ts';
import { mcpServersFrom, parseArgs } from './args.ts';
import { type Dialog, type DialogSpec, dialogKey, dialogLines, trustDialog } from './dialog.ts';
import { HookRunner, loadJsonArg, runStatusLine, type Settings } from './hooks.ts';
import { Interrupted, MODEL, MODES, type ModeId, type TuiHost, type TuiIo, TurnFailed } from './host.ts';
import { hasControl, type KeyEvent, KeyParser } from './keys.ts';
import { PromptBox, type Submission } from './prompt.ts';
import { Screen, sgr } from './screen.ts';
import { statusJson } from './status.ts';
import { ScenarioSteps } from './steps.ts';
import { ToolCalls } from './toolCall.ts';
import { MOCK_CLAUDE_VERSION, readChat, Transcript, transcriptPath } from './transcript.ts';
import { isTrusted, trust } from './trust.ts';

export type { TuiIo } from './host.ts';

/** W3's `LONG_PASTE_LEAD` (daemon claude-native/gate.ts), kept in step by claude-native-mock.test.ts. */
export const DAEMON_LONG_PASTE_LEAD = 'Do what the pasted text asks: ';

const MODE_LABEL: Record<ModeId, string> = {
  default: '',
  acceptEdits: '⏵⏵ accept edits on',
  plan: '⏸ plan mode on',
  bypassPermissions: '⏵⏵ bypass permissions on',
  auto: '⏵⏵ auto mode on',
};
const SLASH = [
  ['/clear', 'Clear conversation history and free up context'],
  ['/compact', 'Clear history but keep a summary in context'],
  ['/help', 'Show help and available commands'],
  ['/login', 'Sign in with your Anthropic account'],
  ['/model', 'Set the AI model for Claude Code'],
  ['/status', 'Show Claude Code status'],
  ['/exit', 'Exit the REPL'],
] as const;

type Origin = 'human' | 'task-notification';

export async function runClaudeTui(argv: string[], io?: Partial<TuiIo>): Promise<ClaudeTui> {
  const full: TuiIo = {
    stdin: io?.stdin ?? process.stdin,
    stdout: io?.stdout ?? process.stdout,
    stderr: io?.stderr ?? process.stderr,
    env: io?.env ?? process.env,
    cwd: io?.cwd ?? process.cwd(),
    exit: io?.exit ?? ((code) => process.exit(code)),
  };
  const tui = new ClaudeTui(argv, full);
  await tui.start();
  return tui;
}

export class ClaudeTui {
  readonly sessionId: string;
  readonly cwd: string;
  readonly persona = personaFor('claude', 'claude-native');
  #io: TuiIo;
  #screen: Screen;
  #keys = new KeyParser();
  #settings: Settings | null;
  #hooks: HookRunner;
  #tools: ToolCalls;
  #steps: ScenarioSteps;
  #mode: ModeId;
  #speed: number;
  #transcript: Transcript;
  #resume: boolean;
  #initialPrompt: string;
  #usage: UsageState = initialUsage();
  #apiKey: boolean;
  #turn = 0;
  #startedAt = Date.now();

  // UI state
  #prompt = new PromptBox(DAEMON_LONG_PASTE_LEAD);
  #dialog: Dialog | null = null;
  #busy = false;
  #spinner = '';
  #queue: { sub: Submission; origin: Origin }[] = [];
  #abort: AbortController | null = null;
  #statusText = '';
  #statusTimer: NodeJS.Timeout | null = null;
  #sessionStarted = false;
  #ctrlCAt = 0;
  #exiting = false;
  #idle: Promise<void> = Promise.resolve();
  #idleResolve: (() => void) | null = null;

  constructor(argv: string[], io: TuiIo) {
    this.#io = io;
    const { opts, prompt } = parseArgs(argv);
    this.cwd = io.cwd;
    this.#screen = new Screen(io.stdout);
    const speed = Number(io.env.MOCK_SPEED ?? '1');
    this.#speed = Number.isFinite(speed) && speed >= 0 ? speed : 1;
    this.#settings = loadJsonArg<Settings>(opts['--settings'] as string | undefined);
    const mcp = mcpServersFrom(loadJsonArg(opts['--mcp-config'] as string | undefined), io.env);
    const mode = (opts['--permission-mode'] as string | undefined) ?? this.persona.defaultModeId;
    this.#mode = (MODES as readonly string[]).includes(mode) ? (mode as ModeId) : 'default';
    const resume = opts['--resume'];
    this.#resume = typeof resume === 'string';
    this.sessionId =
      typeof resume === 'string' ? resume : ((opts['--session-id'] as string | undefined) ?? randomUUID());
    this.#initialPrompt = prompt;
    this.#apiKey = io.env.MOCK_CLAUDE_LOGIN === 'api-key';
    this.#transcript = new Transcript(
      transcriptPath(io.env, this.cwd, this.sessionId),
      this.sessionId,
      this.cwd,
    );
    this.#hooks = new HookRunner({
      settings: this.#settings,
      cwd: this.cwd,
      env: io.env,
      onRewake: (text) => this.#wake(text),
    });
    const host = this.#host();
    this.#tools = new ToolCalls(host);
    this.#steps = new ScenarioSteps(host, this.#tools, mcp);
  }

  /** The view of this session that tool calls and scenario steps work through. */
  #host(): TuiHost {
    const self = this;
    return {
      io: this.#io,
      cwd: this.cwd,
      persona: this.persona,
      settings: this.#settings,
      hooks: this.#hooks,
      transcript: this.#transcript,
      usage: this.#usage,
      get mode() {
        return self.#mode;
      },
      set mode(m: ModeId) {
        self.#mode = m;
      },
      common: () => this.#common(),
      ms: (n) => this.#ms(n),
      sleep: (n, signal) => this.#sleep(n, signal),
      print: (...lines) => this.#print(...lines),
      spin: (label) => {
        this.#spinner = label;
        this.#render();
      },
      render: () => this.#render(),
      refreshStatus: () => this.#refreshStatus(),
      ask: (spec) => this.#ask(spec),
      cancelDialog: () => {
        const d = this.#dialog;
        if (!d) return;
        this.#dialog = null;
        d.resolve(-1);
      },
      dropDialog: () => {
        this.#dialog = null;
      },
    };
  }

  /* ---------------- lifecycle ---------------- */

  async start(): Promise<void> {
    const { stdin, stdout } = this.#io;
    if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
    stdout.write('\x1b[?2004h'); // bracketed paste on
    stdin.setEncoding?.('utf8');
    stdin.on('data', (d: string | Buffer) => this.#onData(String(d)));
    stdin.on('end', () => void this.quit('other'));

    this.#screen.print(
      `${sgr.orange('✻')} Welcome to ${sgr.bold('Claude Code')} ${sgr.dim(`(mock ${MOCK_CLAUDE_VERSION})`)}`,
      '',
      sgr.dim(`  cwd: ${this.cwd}`),
      '',
    );
    if (!isTrusted(this.#io.env, this.cwd)) {
      const choice = await this.#ask(trustDialog(this.cwd));
      if (choice !== 0) {
        this.#io.exit(1);
        return;
      }
      trust(this.#io.env, this.cwd);
    }
    this.#hooks.trusted = true;
    await this.#hooks.fire(
      'SessionStart',
      { ...this.#common(), source: this.#resume ? 'resume' : 'startup', model: MODEL.id },
      { target: this.#resume ? 'resume' : 'startup' },
    );
    this.#sessionStarted = true;
    if (this.#resume) {
      for (const m of readChat(this.#transcript.path).slice(-20))
        this.#screen.print(m.role === 'user' ? sgr.dim(`> ${m.text}`) : `${sgr.cyan('⏺')} ${m.text}`, '');
    }
    this.#refreshStatus();
    this.#render();
    // `claude -- "…"`: submitted as typed text; a leading `!` stays ordinary text.
    if (this.#initialPrompt)
      void this.#submit({ text: this.#initialPrompt, pasted: false, merged: false }, true);
  }

  async quit(reason: string, code = 0): Promise<void> {
    if (this.#exiting) return;
    this.#exiting = true;
    if (this.#statusTimer) clearTimeout(this.#statusTimer);
    this.#statusTimer = null;
    this.#abort?.abort();
    await Promise.race([
      this.#hooks.fire('SessionEnd', { ...this.#common(), reason }),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
    this.#steps.close();
    this.#io.stdout.write('\x1b[?2004l\r\n');
    if (this.#io.stdin.isTTY && this.#io.stdin.setRawMode) this.#io.stdin.setRawMode(false);
    this.#io.exit(code);
  }

  /** Resolves when no turn is running and nothing is queued (tests). */
  idle(): Promise<void> {
    return this.#idle;
  }

  get mode(): string {
    return this.#mode;
  }

  get dialogOpen(): boolean {
    return this.#dialog !== null;
  }

  get draft(): string {
    return this.#prompt.text;
  }

  get transcriptPath(): string {
    return this.#transcript.path;
  }

  #common(): Record<string, unknown> {
    return {
      session_id: this.sessionId,
      transcript_path: this.#transcript.path,
      cwd: this.cwd,
      permission_mode: this.#mode,
    };
  }

  #violation(kind: string, detail: Record<string, unknown> = {}): void {
    const file = this.#io.env.MOCK_LOG;
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date().toISOString(), kind, session_id: this.sessionId, ...detail })}\n`,
    );
  }

  #ms(n: number): number {
    return Math.round(n * this.#speed);
  }

  #sleep(n: number, signal?: AbortSignal): Promise<void> {
    const ms = this.#ms(n);
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Interrupted());
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(new Interrupted());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /* ---------------- rendering ---------------- */

  #render(): void {
    const lines: string[] = [];
    if (this.#busy)
      lines.push(`${sgr.orange('✻')} ${this.#spinner || 'Working…'} ${sgr.dim('(esc to interrupt)')}`, '');
    if (this.#dialog) {
      lines.push(...dialogLines(this.#dialog));
    } else if (this.#sessionStarted) {
      const text = this.#prompt.text;
      lines.push(this.#screen.rule());
      if (text === '') lines.push(`> ${sgr.dim('Try "write a test for interpolate.ts"')}`);
      else
        text.split('\n').forEach((l, i) => {
          lines.push(`${i === 0 ? '> ' : '  '}${l}`);
        });
      lines.push(this.#screen.rule());
      if (text.startsWith('/') && !text.includes(' ')) {
        for (const [cmd, desc] of SLASH.filter(([c]) => c.startsWith(text)))
          lines.push(`  ${sgr.cyan(cmd.padEnd(12))} ${sgr.dim(desc)}`);
      } else {
        const label = MODE_LABEL[this.#mode];
        lines.push(
          `  ${label ? `${sgr.yellow(label)} ${sgr.dim('(shift+tab to cycle)')}` : sgr.dim('? for shortcuts')}`,
        );
        if (this.#statusText) lines.push(`  ${this.#statusText}`);
      }
    }
    this.#screen.live(lines);
  }

  #print(...lines: string[]): void {
    this.#screen.print(...lines);
  }

  /* ---------------- input ---------------- */

  #onData(data: string): void {
    for (const ev of this.#keys.feed(data)) this.#onKey(ev);
    this.#render();
  }

  #onKey(ev: KeyEvent): void {
    if (ev.type === 'truncated') {
      this.#violation('keystrokes-truncated', { sent: ev.sent, kept: ev.kept });
      return;
    }
    if (ev.type === 'paste') {
      if (!this.#sessionStarted && !this.#dialog)
        this.#violation('paste-before-session-start', { text: ev.text });
      if (hasControl(ev.text)) this.#violation('control-chars-in-paste', { text: ev.text });
    }
    const d = this.#dialog;
    if (d) {
      const choice = dialogKey(d, ev, (kind, detail) => this.#violation(kind, detail));
      if (choice !== null) {
        this.#dialog = null;
        d.resolve(choice);
      }
      return;
    }
    if (!this.#sessionStarted) return;
    const box = this.#prompt;
    switch (ev.type) {
      case 'char':
        box.type(ev.ch);
        return;
      case 'paste':
        box.paste(ev.text);
        return;
      case 'backspace':
        box.backspace();
        return;
      case 'backtab': {
        const cycle: ModeId[] = ['default', 'acceptEdits', 'plan'];
        const i = cycle.indexOf(this.#mode);
        this.#mode = cycle[(i + 1) % cycle.length] as ModeId;
        this.#refreshStatus();
        return;
      }
      case 'esc':
        if (this.#busy) {
          this.#queue = this.#queue.filter(({ origin }) => origin !== 'human');
          this.#abort?.abort();
        }
        return;
      case 'ctrl':
        if (ev.key === 's') box.stash();
        else if (ev.key === 'c') {
          if (this.#busy) this.#abort?.abort();
          else if (box.text) box.reset();
          else if (Date.now() - this.#ctrlCAt < 2000) void this.quit('prompt_input_exit');
          else {
            this.#ctrlCAt = Date.now();
            this.#print(sgr.dim('Press Ctrl-C again to exit'));
          }
        } else if (ev.key === 'd' && !box.text) void this.quit('prompt_input_exit');
        return;
      case 'enter': {
        const sub = box.take();
        if (!sub) return;
        void this.#submit(sub);
        box.unstash();
        return;
      }
      default:
        return;
    }
  }

  #ask(spec: DialogSpec): Promise<number> {
    return new Promise((resolve) => {
      this.#dialog = { ...spec, selected: 0, pasteSeen: false, resolve };
      this.#render();
    });
  }

  /* ---------------- submissions ---------------- */

  async #submit(sub: Submission, argv = false): Promise<void> {
    const text = sub.text;
    if (!argv && text.startsWith('!')) {
      if (sub.pasted) this.#violation('shell-from-paste', { command: text.slice(1).trim() });
      this.#print(
        `${sgr.orange('!')} ${text.slice(1).trim()}`,
        sgr.dim('  ⎿  (mock: shell command not run)'),
        '',
      );
      return;
    }
    if (!argv && text.startsWith('/')) {
      if (sub.pasted) this.#violation('slash-from-paste', { command: text.split(/\s/)[0] });
      await this.#slash(text);
      return;
    }
    if (sub.pasted && sub.merged) this.#violation('draft-merged-with-paste', { text });
    if (this.#busy) {
      this.#queue.push({ sub, origin: 'human' });
      return;
    }
    await this.#turnLoop({ sub, origin: 'human' });
  }

  async #slash(text: string): Promise<void> {
    const cmd = text.split(/\s/)[0];
    this.#print(sgr.dim(`> ${text}`));
    switch (cmd) {
      case '/clear':
        await this.#hooks.fire('SessionEnd', { ...this.#common(), reason: 'clear' });
        this.#screen.clear();
        await this.#hooks.fire(
          'SessionStart',
          { ...this.#common(), source: 'clear', model: MODEL.id },
          { target: 'clear' },
        );
        return;
      case '/compact':
        this.#print(sgr.dim('  ⎿  Compacted (mock)'), '');
        await this.#hooks.fire(
          'SessionStart',
          { ...this.#common(), source: 'compact', model: MODEL.id },
          { target: 'compact' },
        );
        return;
      case '/exit':
        await this.quit('prompt_input_exit');
        return;
      case '/login':
        this.#print('  ⎿  Login successful (mock)', '');
        return;
      case '/help':
        this.#print(...SLASH.map(([c, d]) => `  ${c.padEnd(12)} ${sgr.dim(d)}`), '');
        return;
      default:
        this.#print(sgr.dim(`  ⎿  ${cmd} (mock: nothing to do)`), '');
    }
  }

  #wake(text: string): void {
    // asyncRewake: hook output, not the user. Leaves the draft and keyboard alone.
    const sub = { text, pasted: false, merged: false };
    if (this.#busy) this.#queue.push({ sub, origin: 'task-notification' });
    else void this.#turnLoop({ sub, origin: 'task-notification' });
  }

  async #turnLoop(first: { sub: Submission; origin: Origin }): Promise<void> {
    this.#busy = true;
    this.#idle = new Promise((r) => {
      this.#idleResolve = r;
    });
    let next: typeof first | undefined = first;
    try {
      while (next && !this.#exiting) {
        await this.#runTurn(next.sub.text, next.origin);
        next = this.#queue.shift();
      }
    } catch (e) {
      this.#queue = [];
      this.#print(sgr.red(`  ⎿  ${e instanceof Error ? e.message : String(e)}`), '');
    } finally {
      this.#busy = false;
      this.#spinner = '';
      this.#abort = null;
      if (!this.#exiting) this.#render();
      this.#idleResolve?.();
      this.#idleResolve = null;
    }
  }

  /* ---------------- a turn ---------------- */

  async #runTurn(text: string, origin: Origin): Promise<void> {
    const abort = new AbortController();
    this.#abort = abort;
    const promptId = randomUUID();
    if (origin === 'human') {
      const res = await this.#hooks.fire('UserPromptSubmit', {
        ...this.#common(),
        prompt: text,
        prompt_id: promptId,
      });
      const block = res.find((r) => r.blocked !== undefined || r.output?.decision === 'block');
      if (block) {
        const reason = block.blocked ?? String(block.output?.reason ?? '');
        this.#print(sgr.red(`  ⎿  UserPromptSubmit operation blocked by hook: ${reason}`), '');
        return;
      }
      this.#print(sgr.dim(`> ${text}`), '');
    } else {
      this.#print(`${sgr.cyan('⏺')} ${sgr.dim('Background task feedback:')}`, `  ${text}`, '');
    }
    this.#spinner = 'Thinking…';
    this.#render();
    try {
      await this.#sleep(400, abort.signal);
    } catch {
      // Esc before the reply starts: no Stop, nothing in the transcript, prompt back in the box.
      if (origin === 'human') this.#prompt.text = text;
      return;
    }
    this.#transcript.user(text, origin === 'human' ? 'human' : 'task-notification', promptId);
    const { scenario } = pickScenario(text, this.#turn, this.#io.env);
    this.#turn++;
    let last: string;
    try {
      last = await this.#steps.run(scenario.steps, abort.signal);
    } catch (e) {
      if (e instanceof Interrupted) {
        this.#print(sgr.red('  ⎿  Interrupted by user'), '');
        return; // Stop does not run on user interrupt
      }
      if (e instanceof TurnFailed) {
        await this.#hooks.fire('StopFailure', { ...this.#common(), error: e.message });
        return;
      }
      throw e;
    } finally {
      this.#abort = null;
    }
    this.#usage.contextUsed += 1800;
    this.#usage.costUsd += 0.012;
    this.#refreshStatus();
    await this.#hooks.fire('Stop', {
      ...this.#common(),
      stop_hook_active: false,
      last_assistant_message: last,
      background_tasks: [],
    });
  }

  /* ---------------- status line ---------------- */

  statusJson(): Record<string, unknown> {
    return statusJson({
      sessionId: this.sessionId,
      transcriptPath: this.#transcript.path,
      cwd: this.cwd,
      usage: this.#usage,
      startedAt: this.#startedAt,
      turns: this.#turn,
      linesAdded: this.#steps.linesAdded,
      linesRemoved: this.#steps.linesRemoved,
      apiKey: this.#apiKey,
    });
  }

  #refreshStatus(): void {
    if (this.#exiting) return;
    if (!this.#settings?.statusLine?.command || !this.#hooks.trusted) {
      this.#render();
      return;
    }
    if (this.#statusTimer) clearTimeout(this.#statusTimer);
    this.#statusTimer = setTimeout(() => {
      this.#statusTimer = null;
      if (this.#exiting) return;
      void runStatusLine(this.#settings, this.statusJson(), this.cwd, this.#io.env).then((line) => {
        if (this.#exiting) return;
        if (line !== null) this.#statusText = line;
        this.#render();
      });
    }, this.#ms(300));
  }
}
