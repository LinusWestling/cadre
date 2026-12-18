import {
  APP_NAME,
  type ApprovalMode,
  BACKEND_IDS,
  BACKEND_PROVIDER,
  HARNESSES,
  resolveDefaultMode,
} from '@aieditor/shared';
import { useState } from 'react';
import { Avatar } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useAgentStatus } from '../../domains/agents/data.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { BACKEND_LABEL, MODE_LABEL, MODES, STATIC_MODES } from './modeTable.ts';

/** Where an agent's own "accept edits" mode asks less (or more) than the table above says. The mapping is not changed. */
const ACCEPT_EDITS_EXCEPTIONS: [string, string][] = [
  ['Codex', 'commands inside its sandbox run without asking; network access still asks.'],
  ['Claude Code', 'also runs mkdir, rm, mv, cp, sed and touch inside the repo without asking.'],
  ['Gemini CLI', 'web fetches run without asking.'],
  ['Antigravity', 'sandboxed shell commands run without asking.'],
  ['Kimi Code', 'fetch, search and read-only shell commands run without asking; on Windows edits ask.'],
  ['MiniMax Code', 'Auto mode can also approve tool calls other than edits.'],
];

/** st-approvals (D9, D34): app-wide default plus a default per agent, mapped to each CLI's own mode. */
export function ApprovalsSettings() {
  const { settings, patch } = useSettings();
  const { agents } = useAgentStatus();
  // A Yolo default skips the per-session warning for every session it applies to: confirm it here once.
  const [yoloAsk, setYoloAsk] = useState<{ who: string; save: () => Promise<boolean> } | null>(null);
  const [explain, setExplain] = useState(false);
  if (!settings) return <div className="t3">Loading…</div>;
  const choose = (m: ApprovalMode | undefined, who: string, save: () => Promise<boolean>) =>
    m === 'yolo' ? setYoloAsk({ who, save }) : save();
  return (
    <>
      {yoloAsk && (
        <ConfirmModal
          title={`Make Yolo the default for ${yoloAsk.who}?`}
          body={`New sessions with this default will edit files, run commands and use the network without asking you. Each session stays marked in red. Proposed changes to ${APP_NAME} prompts still need your approval.`}
          glyph="bolt"
          glyphTone="bad"
          danger
          confirmLabel="Use Yolo by default"
          testId="yolo-default-confirm"
          onCancel={() => setYoloAsk(null)}
          onConfirm={async () => {
            if (await yoloAsk.save()) setYoloAsk(null);
          }}
        />
      )}
      <label className="card pad row wrap" data-testid="approvals-default">
        <span className="stack grow">
          <b className="sm">Default for new sessions</b>
          <span className="t3 xs">Used by harnesses that inherit the app default.</span>
        </span>
        <select
          className="in"
          value={settings.defaultMode}
          onChange={(e) => {
            const mode = e.currentTarget.value as ApprovalMode;
            choose(mode, 'every agent', () => patch({ defaultMode: mode }));
          }}
        >
          {MODES.map((m) => (
            <option key={m} value={m}>
              {MODE_LABEL[m].label}
            </option>
          ))}
        </select>
      </label>
      <Disclosure label="What Accept edits allows" open={explain} onToggle={() => setExplain(!explain)}>
        <div className="card" style={{ overflow: 'hidden' }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Action</th>
                <th>Default mode</th>
              </tr>
            </thead>
            <tbody>
              {[
                ['Edit files inside the repo or its worktree', 'Apply · revertible', true],
                ['Run a shell command', 'Ask', false],
                ['Network access', 'Ask', false],
                ['Anything outside the repo', 'Ask', false],
              ].map(([a, b, ac]) => (
                <tr key={String(a)}>
                  <td>{a}</td>
                  <td>
                    <span className={`chip${ac ? ' ac' : ''}`}>{b}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="stack t3 xs" style={{ gap: 2 }} data-testid="accept-edits-exceptions">
          <div className="t2 sm">Differs per agent</div>
          {ACCEPT_EDITS_EXCEPTIONS.map(([who, what]) => (
            <div key={who}>
              <b>{who}:</b> {what}
            </div>
          ))}
        </div>
      </Disclosure>
      <div className="sh3">Harness overrides</div>
      <div className="card scroll-x">
        <table className="tbl fit" data-testid="approvals-table">
          <colgroup>
            <col style={{ width: '21%' }} />
            <col style={{ width: '19%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '18%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Default</th>
              <th>Ask all</th>
              <th>Accept edits</th>
              <th>Plan</th>
              <th>
                <span className="bad-t">Yolo</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {BACKEND_IDS.map((b) => {
              const detected = agents?.find((a) => a.backend === b)?.modes;
              const mapping = detected?.length ? detected : (STATIC_MODES[b] ?? []);
              const name = BACKEND_LABEL[b]?.name ?? HARNESSES[b].name;
              const own = settings.backends[b]?.defaultMode;
              const effective = resolveDefaultMode(settings, b);
              const nativeOf = (m: ApprovalMode) => mapping.find((x) => x.mode === m);
              return (
                <tr key={b} data-backend={b}>
                  <td>
                    <div className="row gap-1h">
                      <Avatar provider={BACKEND_PROVIDER[b]} size="s" />
                      <div>
                        <div className="sm">{name}</div>
                        <div className="t3 xs mono">{BACKEND_LABEL[b]?.how}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <select
                      className="pill"
                      style={{ height: 24 }}
                      aria-label={`Default mode for ${name}`}
                      value={own ?? ''}
                      onChange={(e) => {
                        const m = (e.target.value || undefined) as ApprovalMode | undefined;
                        choose(m, name, () =>
                          patch({
                            backends: {
                              [b]: { ...(settings.backends[b] ?? { enabled: true }), defaultMode: m },
                            },
                          }),
                        );
                      }}
                    >
                      <option value="" title={`App default: ${MODE_LABEL[effective].label}`}>
                        App default
                      </option>
                      {own && !nativeOf(own)?.native && (
                        <option value={own} disabled>
                          {MODE_LABEL[own].label} (unavailable)
                        </option>
                      )}
                      {MODES.filter((m) => nativeOf(m)?.native != null).map((m) => (
                        <option key={m} value={m}>
                          {MODE_LABEL[m].label}
                        </option>
                      ))}
                    </select>
                  </td>
                  {MODES.map((m) => {
                    const x = nativeOf(m);
                    return (
                      <td
                        key={m}
                        className={`mono xs ${x?.native ? '' : 't3'} ${m === 'yolo' && x?.native ? 'bad-t' : ''}`}
                        title={x?.note}
                      >
                        {x?.native ? x.native.replace(/([a-z])([A-Z])/g, '$1\u200b$2') : '—'}
                        {x?.unverified ? ' †' : ''}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="t3 xs">
        Applied when a session starts. Each cell is the CLI’s own name for that mode (what {APP_NAME} passes
        it). {APP_NAME} never edits <span className="mono">~/.claude/settings.json</span>,{' '}
        <span className="mono">~/.codex/config.toml</span> or any other CLI config; allow and deny rules in
        those files still apply on top. † not yet confirmed over ACP (research). “—” means the CLI has no such
        mode, so it is greyed out in sessions with that agent.
      </div>
      <KimiAgentApproval className="card pad row" />
    </>
  );
}
