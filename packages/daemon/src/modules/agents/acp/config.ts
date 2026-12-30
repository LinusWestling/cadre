import type { ApprovalMode } from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import type { BackendSink, BackendStartOptions, RelaunchOpts } from '../backend.ts';
import type { AcpBackend } from './backend.ts';
import { sys } from './items.ts';
import type { JsonRpcPeer } from './jsonrpc.ts';
import { nearestEffort, readEfforts, readModels } from './options.ts';
import { nativeMode } from './profiles.ts';
import type { AcpConfigOption, AcpSessionSetup } from './types.ts';

function choices(option: AcpConfigOption): string[] {
  return option.options?.flatMap((o) => ('group' in o ? o.options.map((x) => x.value) : [o.value])) ?? [];
}

/** One live session's approval mode, model and effort: what the agent advertised and how to switch them. */
export class SessionConfig {
  #backend: AcpBackend;
  #peer: JsonRpcPeer;
  #sink: BackendSink;
  #sessionId: () => string;
  #configOptions: AcpConfigOption[] = [];
  #modes: string[] = [];
  #sessionMode: string | undefined;
  #modeOptionId?: string;
  // A contradictory update invalidates an in-flight request too. Its late reply cannot restore authority.
  #verification?: { mode: ApprovalMode; sessionMode: string; confirmed: boolean };
  /** How this CLI switches model: a config option id, `set_model` (unstable `models` field), or not at all. */
  #modelVia: { configId: string } | 'set_model' | null = null;
  #model: string | undefined;
  /** The agent's `thought_level` config option id, when it has one. */
  #effortConfigId: string | undefined;
  #effort: string | undefined;

  constructor(backend: AcpBackend, peer: JsonRpcPeer, sink: BackendSink, sessionId: () => string) {
    this.#backend = backend;
    this.#peer = peer;
    this.#sink = sink;
    this.#sessionId = sessionId;
  }

  get verifiedMode(): ApprovalMode | undefined {
    return this.#verification?.confirmed ? this.#verification.mode : undefined;
  }

  get #modeOption() {
    return this.#configOptions.find((o) => o.category === 'mode' && o.type !== 'boolean');
  }

  /** Advertised native mode ids (modes or mode config option). */
  get modes(): string[] {
    const permission = this.#permissionOption;
    const modes = this.#modeOption?.options ? choices(this.#modeOption) : this.#modes;
    if (!permission?.options) return modes;
    return [...modes.filter((mode) => mode !== 'default'), ...choices(permission)];
  }

  get #permissionOption(): AcpConfigOption | undefined {
    const id = this.#backend.profile.permissionConfigId;
    return id ? this.#configOptions.find((option) => option.id === id) : undefined;
  }

  /** Report a session-mode notification using the permission choice for MiniMax's Default mode. */
  reportMode(native: string | undefined) {
    if (native !== this.#verification?.sessionMode) this.#verification = undefined;
    // A malformed report is different from a CLI with no legacy mode control.
    this.#sessionMode = native ?? '';
    const current =
      this.#backend.profile.permissionConfigId && native === 'default'
        ? this.#permissionOption?.currentValue
        : native;
    const row = this.#backend.profile.modes.find((m) => m.native === current);
    if (row) this.#sink.info({ mode: row.mode });
  }

  /** What session/new, load or resume returned. */
  read(setup: AcpSessionSetup) {
    this.#verification = undefined;
    this.#sessionMode = setup.modes?.currentModeId;
    this.#configOptions = setup.configOptions ?? [];
    this.#modeOptionId = this.#modeOption?.id;
    this.#modes = setup.modes?.availableModes?.map((m) => m.id) ?? [];
    this.#readModel(setup);
    this.#readEffort(setup);
  }

  /** All advertised controls must agree. MiniMax separates session mode from process permissions. */
  #matchesOptions(check: { mode: ApprovalMode; sessionMode: string }): boolean {
    const native = nativeMode(this.#backend.profile, check.mode);
    const permissionId = this.#backend.profile.permissionConfigId;
    const controls = this.#configOptions.filter(
      (o) => o.category === 'mode' || o.id === this.#modeOptionId || o.id === 'mode' || o.id === permissionId,
    );
    if (!permissionId && !this.#modeOptionId)
      return !controls.length && this.#modes.includes(check.sessionMode);
    const option = controls[0];
    const expected = permissionId && native === 'plan' ? 'default' : native;
    return (
      controls.length === 1 &&
      !!option &&
      option.id === (permissionId ?? this.#modeOptionId) &&
      (permissionId !== undefined || option.category === 'mode') &&
      (option.type === 'select' || option.type === undefined) &&
      !!expected &&
      option.currentValue === expected &&
      choices(option).includes(expected) &&
      (!permissionId || this.#modes.includes(check.sessionMode))
    );
  }

  #receiveOptions(options: AcpConfigOption[] | undefined) {
    // Drop the proof before inspecting a possibly malformed notification.
    const check = this.#verification;
    this.#verification = undefined;
    // Retain the control ID after an inconclusive setter reply so the desktop can reapply it.
    if (!Array.isArray(options)) return;
    this.#configOptions = options;
    if (check && this.#matchesOptions(check)) this.#verification = check;
  }

  /** A config_option_update from the agent. */
  update(opts?: AcpConfigOption[]) {
    if (!Array.isArray(opts)) return this.reportMode(undefined);
    this.#receiveOptions(opts);
    this.#readModel({ configOptions: opts });
    this.#readEffort({ configOptions: opts });
  }

  /** Apply the mode, model and effort the session was started with; misses become chat notices. */
  async applyStart(opts: BackendStartOptions): Promise<void> {
    await this.setMode(opts.mode, true);
    const want = opts.model;
    if (want && want !== this.#model) {
      await this.setModel(want).catch((e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        this.#sink.item(
          'append',
          sys(
            'warn',
            `Could not switch to model "${want}": ${why}. It runs on ${this.#model ?? 'its default'}.`,
            'model',
          ),
        );
      });
    }
    const asked = opts.effort;
    const levels = readEfforts({ configOptions: this.#configOptions })?.efforts ?? [];
    const wantEffort = asked ? nearestEffort(asked, levels) : undefined;
    if (asked && wantEffort && wantEffort !== asked)
      this.#sink.item(
        'append',
        sys(
          'info',
          `This model has no effort "${asked}"; using "${wantEffort}", the closest it offers.`,
          'effort',
        ),
      );
    if (wantEffort && wantEffort !== this.#effort) {
      await this.setEffort(wantEffort).catch((e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        this.#sink.item(
          'append',
          sys(
            'warn',
            `Could not set effort "${wantEffort}": ${why}. It runs on ${this.#effort ?? 'its default'}.`,
            'effort',
          ),
        );
      });
    }
  }

  async setMode(mode: ApprovalMode, init: boolean | RelaunchOpts = false): Promise<void> {
    const initial = init === true; // ACP switches in place: RelaunchOpts do not apply
    const native = nativeMode(this.#backend.profile, mode);
    if (!native) throw new RpcFailure('unsupported', `${this.#backend.id} has no ${mode} mode`);
    // A CLI-owned workflow mode cannot confirm an approval policy for Connect.
    if (this.#backend.profile.cliApprovals) {
      this.#verification = undefined;
      return;
    }
    const modeOpt = this.#modeOption;
    const advertised = this.modes;
    if (advertised.length && !advertised.includes(native)) {
      if (initial) {
        this.#sink.item(
          'append',
          sys('warn', `This CLI did not offer mode "${native}"; it runs in its own default.`, 'mode'),
        );
        return;
      }
      throw new RpcFailure('unsupported', `this CLI version does not offer "${native}"`);
    }
    const separate = this.#backend.profile.permissionConfigId;
    const sessionMode = separate ? (native === 'plan' ? 'plan' : 'default') : native;
    const uncertain = !initial && !this.verifiedMode;
    const check = { mode, sessionMode, confirmed: false };
    this.#verification = check;
    if (separate) {
      const permission = this.#permissionOption;
      const wanted = native === 'plan' ? 'default' : native;
      if (permission && (uncertain || permission.currentValue !== wanted))
        await this.#setOption(permission.id, wanted);
      if (uncertain || this.#sessionMode !== sessionMode) await this.#setSessionMode(sessionMode);
    } else if (modeOpt) {
      if (uncertain || modeOpt.currentValue !== native) await this.#setOption(modeOpt.id, native);
    } else if (this.#modes.length || !initial) {
      await this.#setSessionMode(native);
    }
    // A config-only CLI need not expose the legacy session mode. If present it must agree.
    check.confirmed =
      this.#verification === check &&
      this.#matchesOptions(check) &&
      (this.#sessionMode === sessionMode || (!!modeOpt && !separate && this.#sessionMode === undefined));
  }

  async #setOption(configId: string, value: string) {
    const res = await this.#peer.request<{ configOptions?: AcpConfigOption[] }>('session/set_config_option', {
      sessionId: this.#sessionId(),
      configId,
      value,
    });
    this.#receiveOptions(res?.configOptions);
    if (!res?.configOptions) return;
    const actual = res.configOptions.find((o) => o.id === configId)?.currentValue;
    if (typeof actual === 'string' && actual !== value)
      throw new RpcFailure('conflict', `The agent kept approval mode "${actual}".`);
  }

  async #setSessionMode(modeId: string) {
    const result = await this.#peer.request('session/set_mode', { sessionId: this.#sessionId(), modeId });
    // ACP v1 acknowledges set_mode with an empty result (optional metadata).
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      Object.keys(result).some((key) => key !== '_meta')
    ) {
      this.#verification = undefined;
      return;
    }
    this.#sessionMode = modeId;
  }

  /** Report the CLI's model list and current model (session/new, config_option_update). */
  #readModel(setup: Pick<AcpSessionSetup, 'configOptions' | 'models'>) {
    const r = readModels(setup);
    if (!r.models.length) return;
    this.#modelVia = r.configId ? { configId: r.configId } : 'set_model';
    this.#model = r.current;
    this.#sink.info({ models: r.models, ...(r.current ? { model: r.current } : {}) });
  }

  /** Report the agent's effort levels and current one (session/new, config_option_update). */
  #readEffort(setup: Pick<AcpSessionSetup, 'configOptions'>) {
    const r = readEfforts(setup);
    if (!r) return;
    this.#effortConfigId = r.configId;
    this.#effort = r.current;
    this.#backend.noteEfforts({ efforts: r.efforts, ...(r.default ? { default: r.default } : {}) });
    this.#sink.info({ efforts: r.efforts, ...(r.current ? { effort: r.current } : {}) });
  }

  async setEffort(effort: string): Promise<void> {
    const configId = this.#effortConfigId;
    if (!configId) throw new RpcFailure('unsupported', 'this CLI does not offer an effort choice over ACP');
    const res = await this.#peer.request<{ configOptions?: AcpConfigOption[] }>('session/set_config_option', {
      sessionId: this.#sessionId(),
      configId,
      value: effort,
    });
    this.#receiveOptions(res?.configOptions);
    if (res?.configOptions) {
      const actual = res.configOptions.find((o) => o.id === configId)?.currentValue;
      if (typeof actual === 'string' && actual !== effort)
        throw new RpcFailure('conflict', `The agent kept effort "${actual}".`);
    }
    this.#effort = effort;
    this.#sink.info({ effort });
  }

  async setModel(model: string): Promise<void> {
    const via = this.#modelVia;
    if (!via) throw new RpcFailure('unsupported', 'this CLI does not offer a model choice over ACP');
    if (via === 'set_model') {
      await this.#peer.request('session/set_model', { sessionId: this.#sessionId(), modelId: model });
    } else {
      const res = await this.#peer.request<{ configOptions?: AcpConfigOption[] }>(
        'session/set_config_option',
        {
          sessionId: this.#sessionId(),
          configId: via.configId,
          value: model,
        },
      );
      this.#receiveOptions(res?.configOptions);
      if (res?.configOptions) {
        // Effort levels can differ per model (Kimi Highspeed: on/max only).
        this.#readEffort({ configOptions: res.configOptions });
      }
    }
    this.#model = model;
    this.#sink.info({ model });
  }
}
