import { randomUUID } from 'node:crypto';
import {
  type AgentBackendInfo,
  type ApprovalMode,
  BACKEND_PROVIDER,
  type BackendId,
  type ChatItem,
  DEFAULT_APPROVAL_MODE,
  type GitOpResult,
  type HubPromptResult,
  type ModelOption,
  type ParsedParams,
  type PermissionRequest,
  type SessionState,
  type SessionSummary,
  type SessionTask,
} from '@aieditor/shared';
import { fail } from '../../src/core/errors.ts';
import type { EventBus } from '../../src/core/events.ts';
import type {
  AgentBackend,
  HubLaunch,
  McpServerLaunch,
  RelaunchOpts,
} from '../../src/modules/agents/backend.ts';
import {
  type CreateSessionRequest,
  defaultBackend,
  type HubDelivery,
  type HubLimitFor,
  type PromptImage,
  type PromptSource,
  type ReadIntegrations,
  type SessionRegistry,
} from '../../src/modules/sessions/registry.ts';
import { editTask, taskRepo, withTask } from '../../src/modules/sessions/repoTasks.ts';
import {
  archiveTask,
  bind,
  blankBoard,
  changeBoard,
  createCard,
  linkedTask,
  type RepoTasks,
  restoreTask,
  saveChatTask,
  taskSnapshot,
  withoutArchivedTasks,
} from '../../src/modules/sessions/taskBoard.ts';

/**
 * In-memory registry for tests of other modules (W3, W4) before or without real CLIs.
 * Sessions go straight to `idle`; prompts are echoed as an agent reply; nothing is launched.
 */
export class FakeSessionRegistry implements SessionRegistry {
  readonly sessions = new Map<string, { summary: SessionSummary; items: ChatItem[] }>();
  readonly delivered: HubDelivery[] = [];
  #backends = new Map<BackendId, AgentBackend>();
  #perms = new Map<string, PermissionRequest>();
  #tasks = new Map<string, RepoTasks>();
  #hub: ((s: SessionSummary) => HubLaunch | null) | null = null;
  #waiters = new Set<() => void>();

  readonly #bus: EventBus | undefined;

  constructor(bus?: EventBus) {
    this.#bus = bus;
  }

  registerBackend(backend: AgentBackend): void {
    this.#backends.set(backend.id, backend);
  }
  backend(id: BackendId): AgentBackend | undefined {
    return this.#backends.get(id);
  }
  async probeAll(): Promise<AgentBackendInfo[]> {
    return Promise.all([...this.#backends.values()].map((b) => b.probe()));
  }
  list(filter: { repoId?: string; parentId?: string } = {}): SessionSummary[] {
    return [...this.sessions.values()]
      .map((s) => s.summary)
      .filter((s) => (filter.repoId ? s.repoId === filter.repoId : true))
      .filter((s) => (filter.parentId ? s.parentId === filter.parentId : true));
  }
  get(sessionId: string): SessionSummary | undefined {
    return this.sessions.get(sessionId)?.summary;
  }
  erasing() {
    return () => {};
  }
  externalIds(sessionId: string): string[] {
    const id = this.get(sessionId)?.externalId;
    return id ? [id] : [];
  }

  items(sessionId: string): ChatItem[] {
    return this.#entry(sessionId).items;
  }
  /** Always the whole transcript: this one keeps no revisions. */
  transcript(sessionId: string) {
    return { items: this.items(sessionId), cursor: 'fake', partial: false };
  }
  async create(req: CreateSessionRequest): Promise<SessionSummary> {
    const parent = req.parentId ? this.get(req.parentId) : undefined;
    const now = new Date().toISOString();
    const backend = req.backend ?? defaultBackend(req.provider);
    const root = req.taskRepoId ?? parent?.taskRepoId;
    const source = parent ?? (req.handoffFromId ? this.get(req.handoffFromId) : undefined);
    const connectorScope = req.connectorScope ?? source?.connectorScope;
    const summary: SessionSummary = {
      id: randomUUID(),
      repoId: req.repoId,
      ...(connectorScope ? { connectorScope } : {}),
      ...(root && root !== req.repoId ? { taskRepoId: root } : {}),
      worktreePath: req.cwd,
      provider: req.provider,
      backend,
      title: req.title ?? 'New session',
      state: 'idle',
      mode: req.mode ?? DEFAULT_APPROVAL_MODE,
      model: req.model,
      ...(req.effort ? { effort: req.effort } : {}),
      parentId: req.parentId,
      origin: req.origin ?? 'user',
      depth: parent ? parent.depth + 1 : 0,
      externalId: req.resumeExternalId,
      autoDelegate: req.autoDelegate ?? false,
      createdAt: now,
      updatedAt: now,
    };
    if (BACKEND_PROVIDER[backend] !== req.provider)
      fail('bad_request', 'backend does not belong to provider');
    const record = this.#tasks.get(taskRepo(summary));
    if (record)
      Object.assign(
        summary,
        withTask(summary, linkedTask(record, summary.parentId ?? summary.id) ?? { revision: record.version }),
      );
    this.sessions.set(summary.id, { summary, items: [] });
    if (req.prompt) await this.prompt(summary.id, req.prompt, 'desktop');
    return summary;
  }
  async prompt(
    sessionId: string,
    text: string,
    from: PromptSource,
    _images?: PromptImage[],
    _background?: boolean,
    clientSendId?: string,
  ): Promise<void> {
    const e = this.#entry(sessionId);
    const at = new Date().toISOString();
    e.items.push({
      kind: 'user',
      id: randomUUID(),
      at,
      text,
      source: from,
      ...(clientSendId ? { clientSendId, delivery: 'sent' as const } : {}),
    });
    e.items.push({ kind: 'agent', id: randomUUID(), at, text: `echo: ${text}` });
    this.#touch(e.summary, 'idle');
  }
  async cancel(sessionId: string): Promise<void> {
    this.#touch(this.#entry(sessionId).summary, 'idle');
  }
  processes(): { session: SessionSummary; pid: number }[] {
    return [];
  }
  async sleep(): Promise<boolean> {
    return false;
  }
  async tellWorking(): Promise<boolean> {
    return false;
  }
  memoryWarning(): void {}
  async haltForMemory(): Promise<boolean | 'superseded'> {
    return false;
  }
  async removeArchived(sessionId: string) {
    const root = this.get(sessionId);
    if (!root) return [];
    const tree = [root];
    for (const chat of tree) {
      if (!chat.archived) return [];
      tree.push(...this.list({ parentId: chat.id }));
    }
    await this.close(sessionId);
    return tree.map((s) => s.id);
  }
  async close(sessionId: string): Promise<void> {
    for (const child of this.list({ parentId: sessionId })) await this.close(child.id);
    const e = this.#entry(sessionId);
    this.#touch(e.summary, 'stopped');
    this.sessions.delete(sessionId);
  }
  async archive(sessionId: string, archived: boolean): Promise<SessionSummary> {
    if (archived) for (const child of this.list({ parentId: sessionId })) await this.archive(child.id, true);
    const e = this.#entry(sessionId);
    e.summary = archived
      ? { ...e.summary, archived: true, state: 'done', statusLine: 'archived' }
      : { ...e.summary, archived: false };
    this.#touch(e.summary, e.summary.state);
    return this.#entry(sessionId).summary;
  }
  async setMode(sessionId: string, mode: ApprovalMode, opts: { confirmYolo?: boolean } & RelaunchOpts = {}) {
    if (mode === 'yolo' && !opts.confirmYolo) fail('forbidden', 'switching to yolo needs confirmYolo');
    const e = this.#entry(sessionId);
    e.summary = { ...e.summary, mode };
    return e.summary;
  }
  async setModel(sessionId: string, model: string) {
    const e = this.#entry(sessionId);
    e.summary = { ...e.summary, model };
    return e.summary;
  }
  async setEffort(sessionId: string, effort: string) {
    const e = this.#entry(sessionId);
    e.summary = { ...e.summary, effort };
    return e.summary;
  }
  async models(): Promise<ModelOption[]> {
    return [];
  }
  setAutoDelegate(sessionId: string, enabled: boolean): SessionSummary {
    const e = this.#entry(sessionId);
    e.summary = { ...e.summary, autoDelegate: enabled };
    return e.summary;
  }
  async setTask({
    sessionId,
    revision,
    ...fields
  }: ParsedParams<'session.setTask'>): Promise<SessionSummary> {
    await this.updateRepoTask(sessionId, revision, fields);
    return this.#entry(sessionId).summary;
  }
  async setTaskOffer(
    sessionId: string,
    offer: Omit<NonNullable<SessionSummary['taskOffer']>, 'id'> | undefined,
  ) {
    const s = this.get(sessionId);
    if (!s) return false;
    s.taskOffer = offer && { ...offer, id: 'offer' };
    return true;
  }

  async dismissTaskOffer(sessionId: string, offerId: string) {
    if (this.get(sessionId)?.taskOffer?.id === offerId) await this.setTaskOffer(sessionId, undefined);
  }

  board(repo: string) {
    return this.#repoTasks(repo);
  }
  async createBoardTask(p: ParsedParams<'session.createBoardTask'>, guard?: () => void) {
    guard?.();
    const board = this.#repoTasks(p.repoId);
    const { taskId } = createCard(board, p);
    this.#saveTask(p.repoId, board);
    return { taskId };
  }
  async changeBoard(p: ParsedParams<'session.changeBoard'>, guard?: () => void) {
    guard?.();
    this.#saveTask(p.repoId, changeBoard(this.#repoTasks(p.repoId), p.change));
  }
  async bindTask(p: ParsedParams<'session.bindTask'>) {
    this.#saveTask(p.repoId, bind(this.#repoTasks(p.repoId), p));
    return this.#entry(p.sessionId).summary;
  }
  listTasks() {
    return taskSnapshot(this.#tasks);
  }
  async archiveTask(repoId: string, revision: number) {
    this.#saveTask(repoId, archiveTask(this.#repoTasks(repoId), revision));
  }
  async deleteArchivedTasks(tasks: ParsedParams<'session.deleteArchivedTasks'>['tasks']) {
    this.#tasks = withoutArchivedTasks(this.#tasks, tasks);
    this.#bus?.emit('session.tasksChanged', this.listTasks());
  }
  async restoreTask(repoId: string, revision: number) {
    this.#saveTask(repoId, restoreTask(this.#repoTasks(repoId), revision));
  }
  #repoTasks(repoId: string): RepoTasks {
    return structuredClone(this.#tasks.get(repoId) ?? blankBoard(repoId));
  }
  getRepoTask(sessionId: string): SessionTask | undefined {
    const s = this.get(sessionId);
    return s && linkedTask(this.#repoTasks(taskRepo(s)), s.parentId ?? s.id);
  }
  async updateRepoTask(
    sessionId: string,
    revision: number,
    changes: Pick<SessionTask, 'title' | 'criteria' | 'completed'> | null,
  ): Promise<void> {
    const s = this.#entry(sessionId).summary;
    let parent = s;
    while (parent.parentId) parent = this.#entry(parent.parentId).summary;
    const record = editTask(s, this.getRepoTask(sessionId), revision, changes, parent.id);
    const repoId = taskRepo(s);
    this.#saveTask(repoId, saveChatTask(this.#repoTasks(repoId), record, parent.id));
  }
  #saveTask(repoId: string, tasks: RepoTasks) {
    this.#tasks.set(repoId, tasks);
    for (const e of this.sessions.values()) {
      if (taskRepo(e.summary) !== repoId) continue;
      e.summary = withTask(
        e.summary,
        linkedTask(tasks, e.summary.parentId ?? e.summary.id) ?? { revision: tasks.version },
      );
      this.#bus?.emit('session.updated', e.summary);
    }
    this.#bus?.emit('session.tasksChanged', this.listTasks());
  }
  async resumeParentAfterLimit(): Promise<void> {}
  async retry(sessionId: string): Promise<SessionSummary> {
    this.#touch(this.#entry(sessionId).summary, 'idle');
    return this.#entry(sessionId).summary;
  }
  async revertEdit(): Promise<GitOpResult> {
    return { ok: true, command: 'revert', stdout: '', stderr: '', exitCode: 0 };
  }
  waitFor(
    sessionId: string,
    states: SessionState[],
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ) {
    return new Promise<SessionSummary>((resolve, reject) => {
      const check = () => {
        const s = this.get(sessionId);
        if (!s) return done(() => reject(new Error('session closed')));
        if (states.includes(s.state)) done(() => resolve(s));
      };
      const timer = opts.timeoutMs
        ? setTimeout(() => done(() => reject(new Error('timeout'))), opts.timeoutMs)
        : null;
      const done = (f: () => void) => {
        this.#waiters.delete(check);
        if (timer) clearTimeout(timer);
        f();
      };
      opts.signal?.addEventListener('abort', () => done(() => reject(new Error('aborted'))));
      this.#waiters.add(check);
      check();
    });
  }
  async deliverHubMessage(msg: HubDelivery): Promise<HubPromptResult> {
    const to = this.#entry(msg.toSessionId);
    to.items.push({
      kind: 'hub',
      id: randomUUID(),
      at: new Date().toISOString(),
      direction: msg.direction,
      fromSessionId: msg.fromSessionId,
      toSessionId: msg.toSessionId,
      text: msg.text,
      untrusted: true,
    });
    this.delivered.push(msg);
    const started = msg.deliver !== false && !to.summary.archived;
    // Like `prompt`: an agent that answers its task, so a spawn's first turn can be confirmed.
    if (started && msg.direction === 'task') this.#echo(to, msg.text);
    return { delivered: started, started, state: to.summary.state };
  }
  async relaunchHubTask(msg: HubDelivery): Promise<HubPromptResult> {
    const to = this.#entry(msg.toSessionId);
    if (to.summary.archived)
      return { delivered: false, started: false, state: to.summary.state, reason: 'Session is archived' };
    this.delivered.push(msg);
    this.#echo(to, msg.text);
    return { delivered: true, started: true, state: to.summary.state };
  }
  async markStartFailed(sessionId: string, reason: string): Promise<void> {
    const e = this.#entry(sessionId);
    e.items.push({
      kind: 'system',
      id: randomUUID(),
      at: new Date().toISOString(),
      level: 'error',
      text: `This session never started its task: ${reason}`,
      code: 'start-failed',
    });
    e.summary = { ...e.summary, statusLine: `never started · ${reason}` };
    this.#touch(e.summary, 'error');
  }
  pauseForLimit(sessionId: string): SessionSummary {
    const e = this.#entry(sessionId);
    const usagePause = e.summary.usagePause ?? { windowId: 'session', at: new Date().toISOString() };
    e.summary = { ...e.summary, state: 'paused', usagePause, statusLine: 'Paused · usage limit' };
    this.#touch(e.summary, 'paused');
    return e.summary;
  }
  setHubLauncher(fn: (session: SessionSummary) => HubLaunch | null): void {
    this.#hub = fn;
  }
  hubFor(session: SessionSummary): HubLaunch | null {
    return this.#hub?.(session) ?? null;
  }
  setUsageListener(): void {}
  /** The connectors reader, as the connectors module set it. */
  mcpServers: ((scope?: SessionSummary['connectorScope']) => Promise<McpServerLaunch[]>) | null = null;
  setCheckoutRecovery() {}
  setIntegrations(fn: ReadIntegrations): void {
    this.mcpServers = async (scope) => (await fn(scope)).mcpServers;
  }
  observeUsage(): void {}
  setHubLimitReader(_read: HubLimitFor): void {}
  addHubQuestion(p: PermissionRequest): void {
    this.addPermission(p);
  }
  resolveHubQuestion(requestId: string, by?: PromptSource, optionId?: string): void {
    const p = this.#perms.get(requestId);
    if (!p?.limitRaise) return;
    this.#perms.delete(requestId);
    this.#bus?.emit('permission.resolved', {
      requestId,
      sessionId: p.sessionId,
      outcome: by ? 'selected' : 'cancelled',
      by: by ?? 'daemon',
      ...(optionId ? { optionId } : {}),
    });
  }
  permissions(sessionId?: string): PermissionRequest[] {
    return [...this.#perms.values()].filter((p) => (sessionId ? p.sessionId === sessionId : true));
  }
  /** Test helper: raise a permission request as if a backend asked. */
  addPermission(p: PermissionRequest): void {
    this.#perms.set(p.id, p);
    this.#bus?.emit('permission.requested', p);
  }
  async respondPermission(requestId: string): Promise<void> {
    if (!this.#perms.delete(requestId)) fail('not_found', 'no such permission request');
  }
  async answerQuestion(requestId: string): Promise<void> {
    await this.respondPermission(requestId);
  }
  async unsent(): Promise<void> {
    fail('not_found', 'this message was already sent or discarded');
  }
  /** Test helper: move a session to a state (wakes waitFor). */
  setState(sessionId: string, state: SessionState): void {
    this.#touch(this.#entry(sessionId).summary, state);
  }
  /** Publish the session's current summary as the real registry does on a state change. */
  emitUpdated(sessionId: string): void {
    this.#bus?.emit('session.updated', this.#entry(sessionId).summary);
  }
  async stopAll(): Promise<void> {
    this.sessions.clear();
  }

  #echo(e: { items: ChatItem[] }, text: string): void {
    e.items.push({ kind: 'agent', id: randomUUID(), at: new Date().toISOString(), text: `echo: ${text}` });
  }

  #entry(sessionId: string) {
    const e = this.sessions.get(sessionId);
    if (!e) return fail('not_found', 'no such session');
    return e;
  }
  #touch(summary: SessionSummary, state: SessionState) {
    const e = this.sessions.get(summary.id);
    if (e) e.summary = { ...e.summary, state, updatedAt: new Date().toISOString() };
    for (const w of [...this.#waiters]) w();
  }
}
