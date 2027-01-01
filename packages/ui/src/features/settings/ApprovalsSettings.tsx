import { APP_NAME, APPROVAL_MODES, type ApprovalMode } from '@aieditor/shared';
import { useState } from 'react';
import { attempt } from '../../api/action.ts';
import { Disclosure, Empty, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useAgents } from '../../domains/agents/data.ts';
import { MODES } from '../../domains/sessions/logic.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { KimiAgentApproval } from '../../domains/settings/KimiAgentApproval.tsx';
import { useApp } from '../../state/app.tsx';
import { approvalRows } from './modeTable.ts';

const ACCEPT_EDITS_EXCEPTIONS = [
  ['Codex', 'Sandboxed commands run automatically. Network access still asks.'],
  ['Claude Code', 'Allows mkdir, rm, mv, cp, sed and touch in the repository.'],
  ['Gemini CLI', 'Allows web fetches.'],
  ['Antigravity', 'Allows sandboxed shell commands. Deny rules may fail.'],
  [
    'Kimi Code',
    'Allows fetch, search, read-only shell commands and the Agent tool. On Windows, edits still ask.',
  ],
  ['MiniMax Code', 'May also approve other tool calls.'],
];

/** App-wide and per-agent defaults (D9, D34). */
export function ApprovalsSettings() {
  const { toast } = useApp();
  const { settings, patch, saveBackend } = useSettings();
  const { byBackend, loaded, error, reload } = useAgents();
  const [yoloAsk, setYoloAsk] = useState<{ who: string; save: () => Promise<boolean> } | null>(null);
  const [explain, setExplain] = useState(false);
  if (!settings)
    return (
      <div className="settings-surface">
        <Empty>Loading…</Empty>
      </div>
    );
  const choose = (m: ApprovalMode | undefined, who: string, save: () => Promise<boolean>) =>
    m === 'yolo' ? setYoloAsk({ who, save }) : save();
  const rows = approvalRows(settings, byBackend);
  return (
    <>
      {yoloAsk && (
        <ConfirmModal
          title={`Make Yolo the default for ${yoloAsk.who}?`}
          body={`New sessions using Yolo can edit files, run commands and use the network without asking. Changes to ${APP_NAME} prompts still require approval.`}
          glyph="bolt"
          glyphTone="bad"
          danger
          confirmLabel="Use Yolo"
          testId="yolo-default-confirm"
          onCancel={() => setYoloAsk(null)}
          onConfirm={async () => {
            if (await yoloAsk.save()) setYoloAsk(null);
          }}
        />
      )}
      <SettingsGroup title="New sessions">
        <SettingsRow label="Default approval mode" testId="approvals-default" control>
          <select
            className="in"
            aria-label="Default approval mode"
            value={settings.defaultMode}
            onChange={(e) => {
              const mode = e.currentTarget.value as ApprovalMode;
              choose(mode, 'new sessions', () => patch({ defaultMode: mode }));
            }}
          >
            {APPROVAL_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MODES[mode].label}
              </option>
            ))}
          </select>
        </SettingsRow>
        <Disclosure label="What Accept edits allows" open={explain} onToggle={() => setExplain(!explain)}>
          <p className="m0 sm">
            Repository edits can apply automatically. An agent’s own allow and deny rules still apply.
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
      <SettingsGroup title="Agent overrides">
        {error && (
          <div className="settings-block row wrap" role="alert">
            <span className="grow warn-t">{error.message}</span>
            <button type="button" className="btn sm" onClick={() => void reload().catch(() => {})}>
              Retry
            </button>
          </div>
        )}
        {rows.map(({ backend, name, own, configured, inherited, effective, options, reported }) => (
          <SettingsRow
            key={backend}
            label={name}
            hint={
              !reported
                ? loaded && !error
                  ? 'Approval modes unavailable'
                  : undefined
                : (effective?.mode !== configured ||
                    effective?.unverified ||
                    (effective.mode === 'yolo' && effective.note)) && (
                    <>
                      {effective?.mode !== configured && (
                        <span className={effective?.mode === 'yolo' ? 'bad-t' : undefined}>
                          {effective
                            ? `No ${MODES[configured].label}: uses ${MODES[effective.mode].label}`
                            : `No ${MODES[configured].label}`}
                        </span>
                      )}
                      {effective?.unverified && <span className="warn-t"> Approval mode unverified.</span>}
                      {effective?.mode === 'yolo' && effective.note && <span> {effective.note}</span>}
                    </>
                  )
            }
            control
          >
            <select
              className="in"
              aria-label={`Default mode for ${name}`}
              value={own ?? ''}
              disabled={!own && !options.length}
              onChange={(e) => {
                const mode = (e.currentTarget.value || undefined) as ApprovalMode | undefined;
                choose(mode, name, () =>
                  attempt(() => saveBackend(backend, { defaultMode: mode }), toast).then((r) => r.ok),
                );
              }}
            >
              <option value="">
                {/* The mode is above, unless this provider has its own. */}
                {inherited === settings.defaultMode ? 'Default' : `Default · ${MODES[inherited].label}`}
              </option>
              {own && !options.some(({ mode }) => mode === own) && (
                <option value={own} disabled>
                  {MODES[own].label}
                </option>
              )}
              {options.map(({ mode }) => (
                <option key={mode} value={mode}>
                  {MODES[mode].label}
                </option>
              ))}
            </select>
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title="Delegation">
        <KimiAgentApproval />
      </SettingsGroup>
    </>
  );
}
