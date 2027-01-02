import {
  type AgentBackendInfo,
  APP_NAME,
  type ApprovalMode,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { useState, useSyncExternalStore } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { rememberMode } from '../../domains/agents/picks.ts';
import type { SessionActions } from '../../domains/sessions/data.ts';
import { MODE_ORDER, MODES } from '../../domains/sessions/logic.ts';
import { useDefaultMode } from '../../domains/settings/data.ts';
import { overlays } from '../../state/overlays.ts';

export function ModePill({
  mode,
  onClick,
  pending,
  open,
  lockedReason,
  automation,
}: {
  mode: ApprovalMode;
  /** Set in the automation editor: the mode is for every run, and ⇧⇥ does not switch it. */
  automation?: boolean;
  /** The mode menu is open (aria-expanded). */
  open?: boolean;
  onClick: () => void;
  pending?: boolean | undefined;
  lockedReason?: string | undefined;
}) {
  return (
    <button
      type="button"
      className={`mode${mode === 'yolo' ? ' yolo' : ''}${lockedReason ? ' ag-locked' : ''}`}
      title={
        lockedReason ??
        (automation ? 'Approval mode for this automation' : 'Approval mode for this session (⇧⇥)')
      }
      onClick={onClick}
      data-testid="mode-pill"
      aria-haspopup="menu"
      aria-expanded={!!open}
      disabled={pending || !!lockedReason}
      aria-busy={pending}
    >
      <Icon name={MODES[mode].icon} size="s" />
      <span>{pending ? 'Switching…' : MODES[mode].label}</span>
      <Icon name={lockedReason ? 'lock' : 'cd'} size="s" />
    </button>
  );
}

/** Next selectable mode for ⇧⇥ (skips modes this CLI lacks). */
export function nextMode(cur: ApprovalMode, info: AgentBackendInfo | undefined): ApprovalMode {
  const ok = MODE_ORDER.filter((m) => info?.modes.find((r) => r.mode === m)?.native !== null);
  const i = ok.indexOf(cur);
  return ok[(i + 1) % ok.length] ?? cur;
}

/** Approval-mode selector (ag-mode). A mode the CLI lacks is greyed out. */
export function ModeMenu({
  anchor,
  cur,
  info,
  provider,
  onPick,
  onClose,
  inherit,
}: {
  anchor: HTMLElement;
  cur: ApprovalMode;
  info: AgentBackendInfo | undefined;
  provider: ProviderId;
  onPick: (m: ApprovalMode) => void;
  onClose: () => void;
  /** An automation can follow the default from Settings instead of keeping a mode of its own. */
  inherit?: { on: boolean; onPick: () => void };
}) {
  const def = useDefaultMode(info?.backend);
  const items: MenuItem[] = MODE_ORDER.map((m) => {
    const off = info?.modes.find((r) => r.mode === m)?.native === null;
    return {
      label: MODES[m].label,
      icon: MODES[m].icon,
      testid: `mode-${m}`,
      checked: m === cur && !inherit?.on,
      disabled: off,
      ...(off ? { hint: `Not in ${PROVIDERS[provider].label}` } : {}),
      run: () => onPick(m),
    };
  });
  if (inherit)
    items.unshift({ label: 'App default', icon: 'gear', checked: inherit.on, run: inherit.onPick });
  else
    items.push({
      label: 'Default',
      hint: MODES[def].label,
      icon: 'gear',
      divider: true,
      run: () => overlays.openSettings('approvals'),
    });
  return (
    <Menu
      anchor={anchor}
      width={240}
      label="Approval mode"
      items={items}
      onClose={onClose}
      testId="mode-menu"
    />
  );
}

/** Yolo · one-time confirm (ag-yolo-confirm). Names exactly what stops asking. Focus starts on Cancel. */
export function YoloConfirm({
  title,
  provider,
  native,
  automation,
  onCancel,
  onConfirm,
}: {
  title: string;
  automation?: boolean;
  provider: ProviderId;
  native: string | null | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const label = PROVIDERS[provider].label;
  return (
    <Modal
      origin={null}
      title={`Turn on Yolo for “${title}”?`}
      glyph="bolt"
      danger
      width={540}
      onClose={onCancel}
      testId="yolo-confirm"
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn danger fillb"
            onClick={onConfirm}
            data-testid="yolo-confirm-btn"
          >
            <Icon name="bolt" size="s" />
            Turn on Yolo
          </button>
        </>
      }
    >
      <div className="t2 sm">
        {label} will edit files, run commands and use the network <b>without asking you</b>. Changes it
        proposes to {APP_NAME} prompts still need your approval on this computer.
      </div>
      <div className="card pad stack gap-2">
        <div className="row sm">
          <Icon name="undo" size="s" />
          <span>File edits stay revertible in Code review.</span>
        </div>
        <div className="row sm">
          <span className="bad-t">
            <Icon name="warn" size="s" />
          </span>
          <span>Commands and network calls can’t be undone.</span>
        </div>
        <div className="row sm">
          <Icon name="hub" size="s" />
          <span>Sub-sessions it starts run in Yolo too. Spawns still follow Delegation.</span>
        </div>
        <div className="row sm">
          <Icon name="key" size="s" />
          <span>
            {label} switches to <span className="mono">{native ?? 'its no-prompt mode'}</span> for{' '}
            {automation ? 'every run' : 'this session'}. Your {label} config is not changed.
          </span>
        </div>
      </div>
      <div className="t3 xs">
        {automation ? 'Each session it starts is marked' : 'The session stays marked'}{' '}
        <span className="yolo-tag ag-yolo-inline">
          <Icon name="bolt" />
          YOLO
        </span>{' '}
        in the tree, header, strip and composer until you switch back.
      </div>
    </Modal>
  );
}

// A change outlives either view. Opening a different chat must leave its controls usable.
const pending = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function notifyModes() {
  for (const f of listeners) f();
}

export function useSessionMode(
  s: SessionSummary,
  info: AgentBackendInfo | undefined,
  actions: SessionActions,
) {
  const modePending = useSyncExternalStore(
    subscribe,
    () => pending.has(s.id),
    () => false,
  );
  const [ask, setAsk] = useState(false);
  const setMode = async (mode: ApprovalMode, confirmYolo = false) => {
    if (pending.has(s.id)) return;
    if (mode === 'yolo' && !confirmYolo) return setAsk(true);
    pending.add(s.id);
    notifyModes();
    try {
      if (await actions.setMode(mode, { confirmYolo })) rememberMode(s.provider, mode);
    } finally {
      pending.delete(s.id);
      notifyModes();
    }
  };
  const confirmation = ask && (
    <YoloConfirm
      title={s.title}
      provider={s.provider}
      native={info?.modes.find((m) => m.mode === 'yolo')?.native}
      onCancel={() => setAsk(false)}
      onConfirm={() => {
        setAsk(false);
        void setMode('yolo', true);
      }}
    />
  );
  return { modePending, setMode, confirmation };
}
