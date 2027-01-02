import { randomBytes, randomUUID } from 'node:crypto';
import {
  type ApprovalMode,
  CLAUDE_EFFORTS,
  type NativeAttention,
  type ParsedParams,
  type QuestionAnswers,
  type SessionState,
  WOKEN_TEXT,
} from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import type { Logger } from '../../../core/log.ts';
import { claudeConfigDir } from '../../../core/paths.ts';
import { type Pty, ptyEnv, spawnPty, type TerminalHost } from '../../terminal/index.ts';
import type {
  BackendSession,
  BackendSink,
  BackendStartOptions,
  LaunchSpec,
  PromptHooks,
  RelaunchOpts,
} from '../backend.ts';
import { AttentionFeed } from './attention.ts';
import { BackgroundTasks, taskNotes } from './background.ts';
import { BLOCK_MESSAGES, GateError, GateState, isSideQuestion, isTerminalReport, showsWork } from './gate.ts';
import type { HookPayload, HookRouter, HookTarget } from './hooks.ts';
import { InterruptWatch } from './interrupt.ts';
import { MainTranscript } from './mainTranscript.ts';
import { PromptDelivery } from './promptDelivery.ts';
import { PendingRelaunch } from './relaunch.ts';
import { logRelaunch } from './relaunchLog.ts';
import { HubRewake } from './rewake.ts';
import { HeadlessScreen } from './screen.ts';
import { HOOK_TOKEN_ENV, prepareSessionFiles, type SessionFiles } from './settings.ts';
import { endedTasks, returnedAgent, SubagentSessions, stoppedTask } from './subagentSessions.ts';
import { DEFAULT_TIMING, type NativeTiming } from './timing.ts';
import { ToolHooks } from './toolHooks.ts';
import { OPT_ALLOW, oneLine } from './tools.ts';
import { hasTranscript, isSyntheticPrompt, modelAlias } from './transcript.ts';

/** `--permission-mode` per app mode (ARCHITECTURE §5). */
export const NATIVE_MODE_FLAG: Record<ApprovalMode, string> = {
  ask: 'default',
  'accept-edits': 'acceptEdits',
  plan: 'plan',
  yolo: 'bypassPermissions',
};

const MODE_FROM_FLAG = new Map(
  Object.entries(NATIVE_MODE_FLAG).map(([app, flag]) => [flag, app as ApprovalMode]),
);

export { DEFAULT_TIMING, type NativeTiming } from './timing.ts';

export interface NativeDeps {
  terminals: TerminalHost;
  hooks: HookRouter;
  log: Logger;
  /** `<dataDir>/claude-native`: per-session settings files and the hook relay. */
  stateDir: string;
  /** The daemon's data dir: W7's status-line shim writes `<dataDir>/usage/claude/<sessionId>.json`. */
  dataDir?: string;
  relayScript: string;
  /** `http://127.0.0.1:<port>` once the daemon listens. */
  baseUrl: () => string | null;
  launch: LaunchSpec;
  spawn?: typeof spawnPty;
  timing?: Partial<NativeTiming>;
  repoId?: string;
  onClosed?: () => void;
  /** A terminal dialog to answer and/or a queued message changed (`native.attention`). */
  onAttention?: (a: NativeAttention) => void;
  /** Terminal size before the view reports its own. */
  cols?: number;
  rows?: number;
}

const READY_STABLE_MS = 800;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * One Claude native session: the real interactive `claude` in a PTY, observed through hooks and
 * its transcript, written to only through the input gate (§4.3). Approvals go back through the
 * PermissionRequest hook reply; hub messages through asyncRewake; never as keystrokes.
 */
export class NativeSession implements BackendSession, HookTarget {
  readonly token = randomBytes(32).toString('base64url');
  readonly gate = new GateState(() => {
    // A hook can time out without terminal output or a state transition (another card is open).
    this.#attention.schedule();
    if (this.#state === 'running') this.#report();
  });
  readonly #opts: BackendStartOptions;
  readonly #sink: BackendSink;
  readonly #deps: NativeDeps;
  readonly #timing: NativeTiming;
  readonly #log: Logger;
  readonly #terminalId = randomUUID();
  readonly #delivery: PromptDelivery;
  readonly #relaunch = new PendingRelaunch();
  readonly #tools: ToolHooks;
  readonly #subagents: SubagentSessions;
  #claudeId: string;
  /** Claude has this conversation: a prompt was submitted to it (its transcript exists from then on). */
  #prompted = false;
  #mode: ApprovalMode;
  #pty: Pty | null = null;
  #generation = 0;
  readonly #screen: HeadlessScreen;
  #files: SessionFiles | null = null;
  #compacting = false;
  /** Compaction started mid-turn (Claude's own auto-compact): the turn goes on after it. */
  #compactInTurn = false;
  #turnGeneration = 0;
  /** A prompt the user sent or typed started this turn, and no tool ran yet (`#transcript.replied`: no reply). */
  #promptTaken = false;
  #state: SessionState = 'starting';
  readonly #background: BackgroundTasks;
  #statusLine: string | undefined;
  #closed = false;
  #declinedTrust = false;
  /** The model alias in use: `--model` at launch, then `/model` switches (survives a restart). */
  #model: string | undefined;
  /** `--effort` level in use (survives a restart). */
  #effort: string | undefined;
  readonly #attention: AttentionFeed;
  readonly #interrupts: InterruptWatch;
  readonly #transcript: MainTranscript;
  readonly #rewake: HubRewake;
  #cols: number;
  #rows: number;

  constructor(opts: BackendStartOptions, sink: BackendSink, deps: NativeDeps) {
    this.#opts = opts;
    this.#sink = sink;
    this.#deps = deps;
    this.#background = new BackgroundTasks((left, types) => {
      deps.log.info('background tasks changed', { session: opts.sessionId, ...left, types });
      sink.info(left);
    });
    this.#timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.#log = deps.log;
    this.#mode = opts.mode;
    this.#claudeId = opts.resumeExternalId ?? randomUUID();
    this.#cols = deps.cols ?? 120;
    this.#rows = deps.rows ?? 32;
    this.#screen = new HeadlessScreen(this.#cols, this.#rows);
    this.#model = opts.model;
    this.#effort = opts.effort;
    const state = () => this.#state;
    const setState = (s: SessionState, line?: string) => this.#setState(s, line);
    this.#delivery = new PromptDelivery({
      sessionId: opts.sessionId,
      gate: this.gate,
      screen: this.#screen,
      sink,
      log: this.#log,
      timing: this.#timing,
      state,
      setState,
      closed: () => this.#closed || this.gate.exited,
      compacting: () => this.#compacting,
      interrupt: (shouldSend) => this.#interruptForPrompt(shouldSend),
      turn: () => this.#turnGeneration,
      unanswered: () => this.#promptTaken && !this.#transcript.replied,
      generation: () => this.#generation,
      pty: () => this.#requirePty(),
      queuedChanged: () => this.#attention.emit(),
    });
    this.#subagents = new SubagentSessions(sink);
    this.#tools = new ToolHooks({
      cwd: opts.cwd,
      sink,
      gate: this.gate,
      sinkFor: (agentId) => this.#subagents.child(agentId) ?? { sink, sessionId: opts.sessionId },
      state,
      setState,
      watchInterrupt: () => void this.#interrupts.watch(),
    });
    // A resume re-reads the whole transcript: those replies are already in the saved chat (appending
    // them again lands old messages after the newest prompt), unless history is being rebuilt.
    const skipOlder = Boolean(opts.resumeExternalId) && !opts.replayHistory;
    this.#transcript = new MainTranscript({
      sink,
      log: this.#log,
      skipOlder,
      noteModel: (id) => this.#noteModel(id),
      brokenChanged: () => this.#attention.emit(),
    });
    this.#rewake = new HubRewake(this.#timing.rewakePollMs);
    this.#attention = new AttentionFeed({
      screen: this.#screen,
      gate: this.gate,
      facts: () => ({
        sessionId: opts.sessionId,
        terminalId: this.#pty ? this.#terminalId : null,
        queued: this.#delivery.queued,
        transcript: this.#transcript.broken ? 'broken' : 'ok',
      }),
      closed: () => this.#closed,
      emit: deps.onAttention,
    });
    this.#interrupts = new InterruptWatch({
      screen: this.#screen,
      busy: () => this.#state === 'running' || this.#state === 'waiting',
      closed: () => this.#closed,
      interrupted: async () => {
        this.#delivery.dropQueuedInClaude();
        this.#tools.cancelOpenCalls();
        this.#endTurn();
        await this.#transcript.poll();
        this.#setState('idle', 'interrupted');
      },
    });
  }

  get externalId(): string {
    return this.#claudeId;
  }

  get terminalId(): string {
    return this.#terminalId;
  }

  get screen(): HeadlessScreen {
    return this.#screen;
  }

  /* ------------------------------------------------------------------ launch */

  async launch(): Promise<void> {
    const base = this.#deps.baseUrl();
    if (!base) throw new RpcFailure('agent_failed', 'The hook endpoint is not ready yet');
    this.#files = await prepareSessionFiles({
      hookUrl: `${base}/hooks/claude/${this.#opts.sessionId}`,
      relayScript: this.#deps.relayScript,
      stateDir: this.#deps.stateDir,
      sessionId: this.#opts.sessionId,
      cwd: this.#opts.cwd,
      dataDir: this.#deps.dataDir,
      hub: this.#opts.hub,
      mcpServers: this.#opts.mcpServers,
    });
    this.#deps.hooks.register(this.#opts.sessionId, this);
    this.#sink.externalId(this.#claudeId);
    this.#setState('starting', 'starting claude');
    this.#spawn();
  }

  #args(): string[] {
    const l = this.#deps.launch;
    const files = this.#files as SessionFiles;
    // `--resume` of a conversation Claude never saved (no prompt yet: a restart for a mode switch, or
    // the app restarted before the first prompt went in) exits 1. Then the same id starts fresh.
    const resume =
      this.#prompted ||
      hasTranscript(claudeConfigDir({ ...process.env, ...this.#opts.env }), this.#opts.cwd, this.#claudeId);
    return [
      ...l.args,
      ...(resume ? ['--resume', this.#claudeId] : ['--session-id', this.#claudeId]),
      '--settings',
      files.settings,
      ...(files.mcp ? ['--mcp-config', files.mcp] : []),
      '--permission-mode',
      NATIVE_MODE_FLAG[this.#mode],
      ...(this.#model ? ['--model', this.#model] : []),
      ...(this.#effort ? ['--effort', this.#effort] : []),
    ];
  }

  #spawn(): void {
    const gen = ++this.#generation;
    const l = this.#deps.launch;
    const env: Record<string, string> = {
      ...ptyEnv({ ...process.env, ...this.#opts.env }),
      ...(l.env ?? {}),
      [HOOK_TOKEN_ENV]: this.token,
    };
    // The gate tells the input box's placeholder from a draft only by its dim attribute: without
    // colour (NO_COLOR leaks in when the app is started from an agent's shell) every first prompt is
    // refused as "unsent draft".
    delete env.NO_COLOR;
    if (env.FORCE_COLOR === '0') delete env.FORCE_COLOR;
    const pty = (this.#deps.spawn ?? spawnPty)({
      command: l.command,
      args: this.#args(),
      cwd: this.#opts.cwd,
      env,
      cols: this.#cols,
      rows: this.#rows,
    });
    this.#pty = pty;
    this.#delivery.resetConfirms();
    this.#declinedTrust = false;
    this.gate.exited = false;
    this.gate.ready = false;
    pty.onData((d) => {
      if (gen !== this.#generation) return;
      this.#screen.write(d);
      this.#attention.schedule();
    });
    void this.#watchReady(gen);
    pty.onExit(({ exitCode }) => {
      if (gen !== this.#generation) return;
      if (this.#declinedTrust && !this.gate.ready && !this.#closed) {
        this.#delivery.cancel();
        void this.close();
        this.#sink.exited(exitCode, undefined, 'trust-declined');
        return;
      }
      this.gate.exited = true;
      this.#attention.resetDraft();
      this.gate.ready = false;
      this.#delivery.resetConfirms();
      this.#tools.failPending('cancelled');
      this.#subagents.interrupt('exit');
      this.#log.info('claude exited', { session: this.#opts.sessionId, exitCode });
      if (!this.#closed)
        this.#sink.exited(exitCode, exitCode ? `claude exited with code ${exitCode}` : undefined);
    });
    this.#deps.terminals.adopt(
      pty,
      {
        sessionId: this.#opts.sessionId,
        repoId: this.#deps.repoId ?? '',
        cwd: this.#opts.cwd,
        title: 'claude',
        cols: this.#cols,
        rows: this.#rows,
        onUserInput: (data) => {
          // xterm.js answers claude's terminal queries through the same channel: not typing.
          if (!isTerminalReport(data)) {
            this.#attention.resetDraft();
            this.gate.keyboardRevision++;
            this.gate.lastKeyboardAt = Date.now();
          }
          // Esc / Ctrl-C interrupt a turn, and Claude fires no Stop hook for that.
          if (data === '\x1b' || data.includes('\x03')) void this.#interrupts.watch();
        },
        onResize: (cols, rows) => {
          this.#cols = cols;
          this.#rows = rows;
          this.#screen.resize(cols, rows);
          this.#attention.schedule();
        },
      },
      this.#terminalId,
    );
  }

  /* ------------------------------------------------------------------ BackendSession */

  /** Through the input gate (§4.3 rules 1–6): see PromptDelivery. */
  prompt(text: string, from: 'desktop' | 'device', hooks?: PromptHooks): Promise<void> {
    return this.#delivery.prompt(text, from, hooks);
  }

  queueUntil(text: string): 'step' | 'turn' {
    return /^[!/]/.test(text.trimStart()) ? 'turn' : 'step';
  }

  get awaitingStartup(): boolean {
    return this.#delivery.awaitingStartup;
  }

  discardStartupPrompt(itemId: string): boolean {
    return this.#delivery.discardStartupPrompt(itemId);
  }

  sendNow(itemId: string): void {
    this.#delivery.sendNow(itemId);
  }

  async #interruptForPrompt(shouldSend: () => boolean): Promise<boolean | undefined> {
    const screen = await this.#screen.state();
    const rows = this.#screen.rows();
    if (!shouldSend() || this.#state !== 'running' || this.#compacting) return;
    // PostCompact can arrive before the first redraw of the resumed turn.
    if (rows.some((row) => /^\s*[✢✳✶✻✽·]\s+Compacting\b/i.test(row.text))) return false;
    const block = this.gate.check(screen, Date.now());
    if (block === 'screen-unknown' || block === 'typing') return false;
    if (block) return;
    if (!showsWork(rows)) return false;
    // An earlier watch (of an Esc that no longer counts) ends within moments.
    if (this.#interrupts.watching) return false;
    if (!this.#interrupts.takeEsc()) return;
    const turn = this.#turnGeneration;
    void this.#interrupts.watch(() => turn === this.#turnGeneration);
    this.#requirePty().write('\x1b');
    return true;
  }

  async answerDialog(id: string, action: ParsedParams<'native.answer'>['action']): Promise<void> {
    await this.#screen.flushed();
    if ('discardReturnedDraft' in action) return this.#discardReturnedDraft(id);
    const { data, declined, editing } = this.#attention.consume(id, action);
    this.gate.lastKeyboardAt = Date.now();
    this.#requirePty().write(data);
    this.#declinedTrust = declined;
    if (editing) {
      // The editor now belongs to the user. Never submit the returned draft as an image paste.
      this.gate.keyboardRevision++;
      void this.#waitForEditor(false);
    }
    if (data === '\x1b') void this.#interrupts.watch();
  }

  async #discardReturnedDraft(id: string): Promise<void> {
    this.#attention.consumeReturnedDraft(id);
    try {
      // Ctrl+C clears a draft at Claude's idle input. Discard sends only this key, once.
      this.#requirePty().write('\x03');
      if (await this.#waitForEditor(true)) return;
      throw new RpcFailure(
        'conflict',
        'Could not confirm Claude cleared the draft. Check the latest prompt.',
      );
    } finally {
      this.#attention.finishDiscard(id);
    }
  }

  /** Edit may return an empty editor without a Stop hook. Never finish a newer turn. */
  async #waitForEditor(clearing: boolean): Promise<boolean> {
    const generation = this.#generation;
    const turn = this.#turnGeneration;
    const until = Date.now() + (clearing ? this.#timing.commandConfirmMs : this.#timing.screenWaitMs);
    let empty = false;
    do {
      const screen = await this.#screen.state();
      if (!this.isAlive() || generation !== this.#generation || turn !== this.#turnGeneration) return false;
      const block = this.gate.check(screen, Date.now());
      if ((!block || block === 'typing') && !showsWork(this.#screen.rows())) {
        // A brief blank frame can precede the restored draft.
        if (clearing || empty) {
          if (this.#state === 'running' || this.#state === 'waiting') {
            this.#endTurn();
            this.#setState('idle', undefined);
          }
          return true;
        }
        empty = true;
      } else {
        if (clearing ? screen.dialog : screen.input.draft) return false;
        empty = false;
      }
      await sleep(clearing ? 25 : 80);
    } while (
      Date.now() < until &&
      this.isAlive() &&
      generation === this.#generation &&
      turn === this.#turnGeneration
    );
    return false;
  }

  /** Current dialog / queued message, for a view that mounts later. */
  async attention(): Promise<NativeAttention> {
    return this.#attention.read();
  }

  /**
   * SessionStart is skipped when the folder is trusted only after launch (hooks are held back
   * until trust; observed with claude 2.1.318). So readiness also comes from the screen: an empty
   * input box and no dialog, stable for a moment. UserPromptSubmit still confirms each delivery.
   */
  async #watchReady(gen: number): Promise<void> {
    let stableSince = 0;
    while (gen === this.#generation && !this.#closed && !this.gate.exited && !this.gate.ready) {
      const s = await this.#screen.state();
      if (s.input.found && !s.dialog && !s.input.draft) {
        stableSince ||= Date.now();
        if (Date.now() - stableSince >= READY_STABLE_MS && !this.gate.ready) {
          this.#log.info('ready from screen (no SessionStart seen)', { session: this.#opts.sessionId });
          this.#declinedTrust = false;
          this.gate.ready = true;
          if (this.#state === 'starting' || this.#state === 'waiting') this.#setState('idle', undefined);
          return;
        }
      } else stableSince = 0;
      await sleep(150);
    }
  }

  /** Esc interrupts a running turn. Never sent while idle: a double Esc opens Claude's rewind panel. */
  async cancel(): Promise<void> {
    // Held messages are never sent; a queued one is just dropped (no Esc into a startup dialog).
    if (this.#delivery.cancel()) return;
    if (this.#state !== 'running' && this.#state !== 'waiting') return;
    if (!this.#interrupts.takeEsc()) return;
    this.#attention.resetDraft();
    this.#requirePty().write('\x1b');
    void this.#interrupts.watch();
  }

  /**
   * Switch model mid-session. Not `/model`: in Claude 2.1.337 it also saves the model as the
   * user's default for new sessions (their CLI config, which we never change) and asks to confirm.
   * Instead claude restarts with `--resume --model <alias>` once idle (queued meanwhile, Stop drops
   * it), like a mode change. A draft in Claude's input box refuses (it would be lost).
   */
  async setModel(model: string, opts: RelaunchOpts = {}): Promise<void> {
    if (!/^[A-Za-z0-9._[\]-]{1,64}$/.test(model)) throw new RpcFailure('bad_request', 'Not a model name');
    if (model === this.#model) {
      this.#relaunch.drop('model');
      this.#publishPending();
      return;
    }
    await this.#delivery.waitIdle(`switch to ${model}`, 'model');
    await this.#want('model', model, opts, 'switch model');
  }

  /**
   * Switch reasoning effort mid-session: restarts claude with `--resume --effort <level>` once idle, the
   * same way as a model switch (`/effort` would be typed into the TUI and may save a user default).
   */
  async setEffort(effort: string, opts: RelaunchOpts = {}): Promise<void> {
    if (!CLAUDE_EFFORTS.includes(effort)) throw new RpcFailure('bad_request', 'Not an effort level');
    if (effort === this.#effort) {
      this.#relaunch.drop('effort');
      this.#publishPending();
      return;
    }
    await this.#delivery.waitIdle(`switch to ${effort} effort`, 'effort');
    await this.#want('effort', effort, opts, 'switch effort');
  }

  /** Records a model / effort change; restarts now, or queues it while sub-agents run (unless forced). */
  async #want(reason: 'model' | 'effort', value: string, opts: RelaunchOpts, what: string): Promise<void> {
    if (this.gate.injecting || this.#tools.openPermissions)
      throw new RpcFailure('conflict', `Wait until Claude is idle to ${what}`);
    const defer = !opts.force && this.#subagents.live().length > 0;
    if (!defer && this.#pty && !this.gate.exited && (await this.#screen.state()).input.draft)
      throw new RpcFailure('conflict', BLOCK_MESSAGES.draft, { gate: 'draft' });
    this.#relaunch.want(reason, value, opts);
    this.#flushPending(true);
  }

  #publishPending(): void {
    this.#sink.info({ pendingRelaunch: this.#relaunch.summary(this.#subagents.live().length) });
  }

  /**
   * Restarts for the queued model / effort / mode when nothing is in the way: no running sub-agent
   * (unless forced), and (unless `direct`) Claude idle. `direct` is the call that has already
   * waited for the turn itself.
   */
  #flushPending(direct = false): void {
    if (!this.#relaunch.pending || this.#closed || !this.#pty) return;
    const step = this.#relaunch.take({
      sessionId: this.#opts.sessionId,
      mode: this.#mode,
      liveChildren: this.#subagents.live(),
      turnOver: direct || (this.#state === 'idle' && !this.#tools.openPermissions && !this.gate.injecting),
    });
    if (!step) {
      this.#publishPending();
      return;
    }
    const info: { model?: string; effort?: string } = {};
    if (step.model !== undefined) info.model = this.#model = step.model;
    if (step.effort !== undefined) info.effort = this.#effort = step.effort;
    logRelaunch(this.#deps.dataDir, step.entry);
    this.#sink.info({ ...info, pendingRelaunch: null });
    this.#restart(step.statusLine);
  }

  /** A sub-agent ended: when it was the last one, the queued restart follows after a short grace. */
  #scheduleFlush(): void {
    this.#publishPending();
    if (!this.#relaunch.pending || this.#subagents.live().length) return;
    this.#relaunch.schedule(this.#timing.relaunchGraceMs, () => this.#flushPending());
  }

  #restart(statusLine: string): void {
    if (!this.#pty || this.#closed) return;
    this.#subagents.interrupt('restart');
    const old = this.#pty;
    this.#generation += 1; // ignore the old process's exit
    old.kill();
    // The old process's rows (its dialogs included) must not outlive it in the gate's screen.
    this.#attention.resetDraft();
    this.#screen.write('\x1bc');
    this.gate.ready = false;
    this.#setState('starting', statusLine);
    this.#delivery.restart(() => this.#spawn());
  }

  /** The transcript names the model behind each reply: follows a `/model` typed in the terminal. */
  #noteModel(id: string): void {
    // opusplan switches between Opus and Sonnet by itself: nothing to follow.
    if (this.#model === 'opusplan') return;
    const alias = modelAlias(id);
    const cur = this.#model;
    if (alias === cur || (cur && id.includes(cur))) return;
    this.#model = alias;
    this.#sink.info({ model: alias });
  }

  /**
   * Claude's mode is a launch flag (`--permission-mode`), so a mode change restarts claude with
   * `--resume` while it is idle. The user's own shift+tab in the terminal still works too.
   */
  async setMode(mode: ApprovalMode, opts: RelaunchOpts = {}): Promise<void> {
    if (mode === this.#mode && !(opts.force && this.#relaunch.modeRestart)) return;
    this.#mode = mode;
    this.#relaunch.wantMode(mode, opts);
    if (
      this.#state === 'running' ||
      this.#state === 'waiting' ||
      this.gate.injecting ||
      this.#tools.openPermissions
    ) {
      // Mid-turn: restarting would kill the turn, so the flag follows once Claude is idle. Yolo counts
      // at once: what is waiting for an answer is allowed, and so is every request until the restart.
      this.#relaunch.defer();
      this.#publishPending();
      if (mode === 'yolo')
        for (const id of this.#tools.permissionIds()) {
          await this.respond(id, OPT_ALLOW);
          // The app's approval card goes away as if it had been answered (the hook already was).
          this.#sink.permissionGone(id, 'answered-elsewhere');
        }
      return;
    }
    this.#flushPending(true);
  }

  async respond(requestId: string, optionId: string, answers?: QuestionAnswers): Promise<void> {
    this.#tools.respond(requestId, optionId, answers);
  }

  /** Hub text (already in the registry's envelope) goes out through asyncRewake, never the keyboard. */
  isSideQuestion(text: string): boolean {
    return isSideQuestion(text);
  }

  isAlive(): boolean {
    return !this.#closed && !this.gate.exited;
  }

  get pid(): number | undefined {
    return this.#pty?.pid;
  }

  /** Not while a prompt is being typed or pasted into the terminal: closing would lose it. */
  async canSleep(): Promise<boolean> {
    if (this.gate.injecting || this.#tools.openPermissions || this.#delivery.waiting) return false;
    return !(await this.#screen.state()).input.draft;
  }

  async deliverHubMessage(text: string, _fromSessionId: string, signal?: AbortSignal): Promise<void> {
    if (!this.isAlive()) throw new Error('Claude is no longer running');
    await this.#rewake.push(text, signal);
    if (signal && this.#state === 'idle') {
      this.#transcript.turnStarted();
      this.#setState('running', 'thinking');
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#delivery.resetConfirms();
    this.#subagents.interrupt('close');
    this.#relaunch.cancelTimer();
    this.#attention.stop();
    this.#deps.onClosed?.();
    this.#tools.failPending('cancelled');
    this.#rewake.close();
    this.#transcript.stop();
    this.#subagents.stopTails();
    this.#background.dispose();
    this.#deps.hooks.unregister(this.#opts.sessionId, this);
    this.#generation += 1;
    this.#pty?.kill();
    this.#deps.terminals.release(this.#terminalId);
    this.#screen.dispose();
    await this.#files?.remove().catch(() => {});
  }

  /* ------------------------------------------------------------------ hooks */

  /**
   * The user cycled Claude's mode in its own terminal (⇧⇥): every hook carries `permission_mode`,
   * so the app's mode pill follows. Claude modes with no app equivalent (auto, dontAsk) are ignored.
   */
  #followMode(raw: unknown): void {
    // A mode picked in the app is waiting for its restart: the old process still reports the old one.
    if (typeof raw !== 'string' || this.#relaunch.modeRestart) return;
    const mode = MODE_FROM_FLAG.get(raw);
    // A hook cannot grant itself Yolo. Only launch or a confirmed mode change can.
    if (!mode || mode === 'yolo' || mode === this.#mode) return;
    this.#mode = mode;
    this.#sink.info({ mode });
  }

  async onHook(p: HookPayload, signal: AbortSignal): Promise<unknown> {
    if (this.#closed) return {};
    this.#interrupts.hook();
    this.#followMode(p.permission_mode);
    // Every hook carries the transcript path: pick it up from whichever arrives first.
    const tp = str(p.transcript_path);
    if (tp) this.#transcript.follow(tp);
    const ev = p.hook_event_name;
    switch (ev) {
      case 'PreCompact':
        this.#startCompact();
        return {};
      case 'PostCompact':
        this.#endCompact();
        return {};
      case 'SessionStart':
        return this.#onSessionStart(p);
      case 'UserPromptSubmit':
        return this.#onPrompt(p);
      case 'PreToolUse': {
        // A sub-agent about to run a tool is working, whatever we thought: continued by its parent
        // (SendMessage) or started before the app restarted.
        const agentId = str(p.agent_id);
        if (agentId && this.#subagents.ensure(agentId, str(p.agent_type), this.#transcript.path))
          this.#report();
        if (!agentId) this.#promptTaken = false;
        return this.#tools.preTool(p);
      }
      case 'PermissionRequest':
        this.#attention.invalidate();
        // Claude can still ask even when launched with bypassPermissions.
        return this.#tools.permission(p, signal, this.#mode === 'yolo');
      case 'PostToolUse': {
        const task = stoppedTask(p);
        if (task) this.#subagentEnded(task, 'stopped');
        const returned = returnedAgent(p);
        if (returned) await this.#subagentDone(returned);
        return this.#tools.postTool(p, false);
      }
      case 'PostToolUseFailure':
        return this.#tools.postTool(p, true);
      case 'Notification':
        if (p.notification_type === 'permission_prompt' && this.#tools.openPermissions === 0)
          this.#setState('waiting', 'waiting for your answer');
        return {};
      case 'SubagentStart':
        return this.#onSubagentStart(p);
      case 'SubagentStop':
        if (await this.#subagents.stop(p)) {
          this.#report();
          this.#scheduleFlush();
        }
        return {};
      case 'Stop':
        return this.#onStop(p);
      case 'StopFailure':
        return this.#onStopFailure(p);
      case 'Elicitation':
        this.#attention.invalidate();
        this.gate.elicitations.add(`${str(p.mcp_server_name) ?? ''}:${str(p.message) ?? ''}`);
        this.#setState('waiting', 'waiting for your answer');
        return {};
      case 'ElicitationResult':
        this.gate.elicitations.clear();
        this.#attention.invalidate();
        return {};
      case 'SessionEnd':
        this.gate.ready = false;
        this.#attention.resetDraft();
        this.#endTurn();
        // After a restart the old process's SessionEnd can arrive behind the new SessionStart (seen
        // with claude 2.1.341). A process that is still at its input box becomes ready again.
        void this.#watchReady(this.#generation);
        return {};
      default:
        return {};
    }
  }

  async onRewake(signal: AbortSignal): Promise<string | null | 'gone'> {
    if (this.#closed) return 'gone';
    return this.#rewake.wait(signal);
  }

  #onSessionStart(p: HookPayload): unknown {
    this.#attention.resetDraft();
    const sid = str(p.session_id);
    if (sid && sid !== this.#claudeId) {
      // `/clear` starts a new conversation: it is saved only once a prompt goes in.
      this.#claudeId = sid;
      this.#prompted = false;
      this.#sink.externalId(sid);
    }
    const tp = str(p.transcript_path);
    if (tp) this.#transcript.follow(tp);
    this.gate.clearDialogs();
    this.#declinedTrust = false;
    this.gate.ready = true;
    // A compacted conversation goes on in the same process; any other start has nothing in the background.
    if (p.source === 'compact') {
      this.#endCompact();
      return {};
    }
    this.#background.clear();
    this.#setState('idle', undefined);
    return {};
  }

  /** `/compact` sends no prompt hook and can take a minute: the chat says it is at work, not Ready. */
  #startCompact(): void {
    if (this.#compacting) return;
    this.#compacting = true;
    this.#compactInTurn = this.#state === 'running';
    this.#setState('running', 'compacting the conversation');
  }

  /** PostCompact and SessionStart(compact) both arrive: only the first one ends it. */
  #endCompact(): void {
    if (!this.#compacting) return;
    this.#compacting = false;
    this.#sink.item('append', {
      kind: 'system',
      id: randomUUID(),
      at: now(),
      level: 'info',
      text: 'Conversation compacted',
      code: 'compacted',
    });
    if (this.#compactInTurn) this.#setState('running', 'thinking');
    else this.#setState('idle', undefined);
  }

  async #onPrompt(p: HookPayload): Promise<unknown> {
    const prompt = str(p.prompt) ?? '';
    if (this.#delivery.confirmSide(prompt)) return {};
    const synthetic = isSyntheticPrompt(prompt);
    this.#attention.resetDraft(synthetic || p.agent_id ? '' : prompt);
    this.#turnGeneration += 1;
    this.#promptTaken = !synthetic;
    this.#prompted = true;
    const tp = str(p.transcript_path);
    if (tp) this.#transcript.follow(tp);
    this.#transcript.turnStarted();
    this.#setState('running', 'thinking');
    if (synthetic) {
      for (const t of endedTasks(prompt)) {
        if (t.how === 'done') await this.#subagentDone(t.id);
        else this.#subagentEnded(t.id, t.how);
      }
      // Not typed by the user. The chat folds these lines away with the calls around them. Another agent's
      // message has its own item: only the start of the turn is marked for it.
      const notes = taskNotes(prompt);
      const line = { kind: 'system', at: now() } as const;
      for (const { text, failed } of notes) {
        const level = failed ? 'warn' : 'info';
        this.#sink.item('append', { ...line, id: randomUUID(), level, text, code: 'task-notification' });
      }
      if (!notes.length)
        this.#sink.item('append', {
          ...line,
          id: randomUUID(),
          level: 'info',
          text: WOKEN_TEXT,
          code: 'task-notification',
        });
      return {};
    }
    this.#sink.info({ scheduled: this.#background.isScheduled(prompt) });
    // Sent by us: the registry already recorded this prompt when session.prompt came in.
    if (this.#delivery.confirm(prompt)) return {};
    // Typed straight into the terminal.
    this.#sink.item('append', { kind: 'user', id: randomUUID(), at: now(), text: prompt, source: 'desktop' });
    return {};
  }

  #onSubagentStart(p: HookPayload): unknown {
    const agentId = str(p.agent_id);
    if (!agentId) return {};
    const agentType = str(p.agent_type);
    // Known already: its parent continued it (SendMessage), which is no new Agent call to take the input of.
    const input = this.#subagents.has(agentId) ? {} : this.#tools.takeAgentCall(agentType);
    this.#subagents.start(agentId, agentType, input, this.#transcript.path);
    this.#report();
    if (this.#relaunch.pending) this.#publishPending();
    return {};
  }

  /** An API error ended the turn. Claude itself still runs: the next message goes in as usual. */
  #onStopFailure(p: HookPayload): unknown {
    const said = str(p.last_assistant_message) ?? str(p.error_details);
    // The same card and state as an ACP agent's expired login (sessions/promptDelivery.ts `signedOut`).
    const signedOut = p.error === 'authentication_failed' || /\brun \/login\b/i.test(said ?? '');
    const text = oneLine(
      said ?? (signedOut ? 'The login has expired.' : (str(p.error) ?? 'Claude stopped with an error')),
      300,
    );
    this.#sink.item('append', {
      kind: 'system',
      id: randomUUID(),
      at: now(),
      text,
      ...(signedOut ? { level: 'warn', code: 'auth-expired' } : { level: 'error' }),
    });
    this.#endTurn();
    if (signedOut) this.#setState('login-needed', 'login needed');
    else this.#setState('error', 'stopped with an error');
    return {};
  }

  /** A sub-agent's report came back. Its SubagentStop said so already, except for helpers that get none. */
  async #subagentDone(agentId: string): Promise<void> {
    if (!(await this.#subagents.finish(agentId))) return;
    this.#report();
    this.#scheduleFlush();
  }

  /** A sub-agent was stopped or failed, which no SubagentStop tells. Other tasks (shell commands) are ignored. */
  #subagentEnded(agentId: string, how: 'stopped' | 'failed'): void {
    if (!this.#subagents.end(agentId, how)) return;
    this.#tools.endAgent(agentId);
    this.#report();
    this.#scheduleFlush();
  }

  async #onStop(p: HookPayload): Promise<unknown> {
    const gen = this.#generation;
    const ended = this.#subagents.unlisted(p);
    await this.#transcript.poll();
    this.#transcript.turnEnded(str(p.last_assistant_message), this.#model);
    for (const id of ended) await this.#subagents.finish(id);
    this.#endTurn();
    // Before the state: whoever sees the turn end also sees what goes on after it.
    // Not from a CLI that exited or was replaced meanwhile: its background tasks are gone.
    if (gen === this.#generation && !this.gate.exited) this.#background.turnEnded(p);
    this.#setState('idle', undefined);
    return {};
  }

  /** A turn ended: no dialog can still be open, and stale approval cards are withdrawn. */
  #endTurn(): void {
    this.#turnGeneration += 1;
    this.#promptTaken = false;
    this.#compacting = false;
    this.#tools.endTurn();
    this.gate.clearDialogs();
  }

  #setState(state: SessionState, statusLine?: string): void {
    if (this.#state === 'waiting' || state === 'waiting') this.#attention.schedule();
    this.#state = state;
    this.#statusLine = statusLine;
    this.#report();
    // The turn is over: now a mode / model / effort picked mid-turn can become a launch flag.
    if (state === 'idle' && this.#relaunch.pending) queueMicrotask(() => this.#flushPending());
  }

  /**
   * Tell the app the state. A turn that ended while sub-agents still run is work in progress: the session
   * shows as working (and `wait` on it does not return) until the last one stops. Our own state stays idle,
   * so a new message is delivered at once.
   */
  #report(): void {
    if (this.#state === 'running' && this.gate.needsTerminal) {
      this.#sink.state('waiting', 'waiting for your answer');
      return;
    }
    const subs = this.#state === 'idle' ? this.#subagents.live().length : 0;
    if (subs) this.#sink.state('running', `waiting on ${subs} sub-agent${subs === 1 ? '' : 's'}`);
    else this.#sink.state(this.#state, this.#statusLine);
  }

  #requirePty(): Pty {
    if (!this.#pty || this.gate.exited) throw new GateError('exited', BLOCK_MESSAGES.exited);
    return this.#pty;
  }
}
