import { APP_NAME, APPROVAL_MODES, type ApprovalMode } from '@aieditor/shared';
import { useState } from 'react';
import { attempt } from '../../api/action.ts';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useAgentStatus } from '../../domains/agents/data.ts';
import { MODES } from '../../domains/sessions/logic.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { useApp } from '../../state/app.tsx';
import { approvalRows } from './modeTable.ts';

const ACCEPT_EDITS_EXCEPTIONS = [
  ['Codex', 'Sandboxed commands can run without asking. Network access still asks.'],
  ['Claude Code', 'Also runs mkdir, rm, mv, cp, sed and touch inside the repo without asking.'],
  ['Gemini CLI', 'Web fetches run without asking.'],
  ['Antigravity', 'Sandboxed shell commands run without asking.'],
  ['Kimi Code', 'Fetch, search and read-only shell commands run without asking. On Windows edits ask.'],
  ['MiniMax Code', 'Auto mode can also approve tool calls other than edits.'],
];

function ModeComparison({ rows }: { rows: ReturnType<typeof approvalRows> }) {
  return (
    <>
      <div className="scroll-x">
        <table className="tbl" data-testid="approvals-table" aria-label="Supported approval modes">
          <thead>
            <tr>
              <th scope="col">Backend</th>
              {APPROVAL_MODES.map((mode) => (
                <th scope="col" key={mode}>
                  <span className={mode === 'yolo' ? 'bad-t' : undefined}>{MODES[mode].label}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ backend, name, how, mapping }) => (
              <tr key={backend} data-backend={backend}>
                <th scope="row">
                  <div className="sm t2">{name}</div>
                  <div className="xs mono">{how}</div>
                </th>
                {mapping.map(({ mode, native, note, unverified }) => (
                  <td
                    key={mode}
                    className={`mono xs ${!native ? 't3' : mode === 'yolo' ? 'bad-t' : ''}`}
                    title={note}
                  >
                    {native ?? '—'}
                    {unverified ? ' †' : ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m0 t3 xs">
        Each cell shows the CLI mode {APP_NAME} requests when a session starts. A dash means unavailable. †
        means unconfirmed over ACP. {APP_NAME} leaves CLI configuration files unchanged, so their allow and
        deny rules still apply.
      </p>
    </>
  );
}

/** App-wide default plus a default per backend, mapped to each CLI's own mode (D9, D34). */
export function ApprovalsSettings() {
  const { toast } = useApp();
  const { settings, patch, saveBackend } = useSettings();
  const { agents } = useAgentStatus();
  // A Yolo default skips the per-session warning for every session it applies to. Confirm it here once.
  const [yoloAsk, setYoloAsk] = useState<{ who: string; save: () => Promise<boolean> } | null>(null);
  const [explain, setExplain] = useState(false);
  const [others, setOthers] = useState(false);
  const [compare, setCompare] = useState(false);
  if (!settings) return <div className="t3">Loading…</div>;
  const choose = (m: ApprovalMode | undefined, who: string, save: () => Promise<boolean>) =>
    m === 'yolo' ? setYoloAsk({ who, save }) : save();
  const rows = approvalRows(settings, agents);
  const override = ({ backend, name, own, effective, inheritLabel, options }: (typeof rows)[number]) => (
    <label key={backend} className="settings-row" data-backend={backend}>
      <span className="stack grow gap-1">
        <b>{name}</b>
        <span className="t3 xs">
          Effective mode ·{' '}
          <span className={effective === 'yolo' ? 'bad-t' : undefined}>
            {effective ? MODES[effective].label : 'Unavailable'}
          </span>
        </span>
      </span>
      <select
        className="in"
        aria-label={`Default mode for ${name}`}
        value={own ?? ''}
        onChange={(e) => {
          const mode = (e.currentTarget.value || undefined) as ApprovalMode | undefined;
          choose(mode, name, () =>
            attempt(() => saveBackend(backend, { defaultMode: mode }), toast).then((r) => r.ok),
          );
        }}
      >
        <option value="">{inheritLabel}</option>
        {own && !options.includes(own) && (
          <option value={own} disabled>
            {MODES[own].label} (unavailable)
          </option>
        )}
        {options.map((mode) => (
          <option key={mode} value={mode}>
            {MODES[mode].label}
          </option>
        ))}
      </select>
    </label>
  );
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
      <SettingsGroup title="New sessions">
        <label className="settings-row" data-testid="approvals-default">
          <span className="stack grow gap-1">
            <b>Default approval mode</b>
            <span className="t3 xs">Used by agents that inherit the app default.</span>
          </span>
          <select
            className="in"
            aria-label="Default approval mode"
            value={settings.defaultMode}
            onChange={(e) => {
              const mode = e.currentTarget.value as ApprovalMode;
              choose(mode, 'every agent', () => patch({ defaultMode: mode }));
            }}
          >
            {APPROVAL_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MODES[mode].label}
              </option>
            ))}
          </select>
        </label>
        <Disclosure label="What Accept edits allows" open={explain} onToggle={() => setExplain(!explain)}>
          <p className="m0 sm">
            Repository edits can apply automatically. Some agents also run commands or use the network.
          </p>
          <div className="stack gap-1 t3 xs" data-testid="accept-edits-exceptions">
            {ACCEPT_EDITS_EXCEPTIONS.map(([who, what]) => (
              <div key={who}>
                <b className="t2">{who}</b> · {what}
              </div>
            ))}
          </div>
        </Disclosure>
      </SettingsGroup>
      <SettingsGroup title="Per-backend overrides">
        {rows.filter((row) => row.featured).map(override)}
        <Disclosure label="Other backends" open={others} onToggle={() => setOthers(!others)}>
          {rows.filter((row) => !row.featured).map(override)}
        </Disclosure>
        <Disclosure label="Compare supported modes" open={compare} onToggle={() => setCompare(!compare)}>
          <ModeComparison rows={rows} />
        </Disclosure>
      </SettingsGroup>
      <SettingsGroup title="Delegation">
        <KimiAgentApproval className="settings-row" />
      </SettingsGroup>
      <p className="m0 t3 xs">Choosing Yolo opens a confirmation before saving.</p>
    </>
  );
}
