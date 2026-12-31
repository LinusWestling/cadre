import {
  type AgentBackendInfo,
  APP_NAME,
  type ApprovalMode,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { PortalPopover } from '../../design/Popover.tsx';
import { MODE_ORDER, MODES, resolveDraftMode } from '../../domains/sessions/logic.ts';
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
        (automation
          ? 'Approval mode for this automation'
          : mode === 'yolo'
            ? 'Yolo · no tool approvals (⇧⇥)'
            : 'Approval mode for this session (⇧⇥)')
      }
      aria-label={mode === 'yolo' && !pending ? 'Yolo · no tool approvals' : undefined}
      onClick={onClick}
      data-testid="mode-pill"
      aria-haspopup="menu"
      aria-expanded={!!open}
      disabled={pending || !!lockedReason}
      aria-busy={pending}
    >
      <Icon name={MODES[mode].icon} size="s" />
      <span>
        {pending ? 'Switching…' : MODES[mode].label}
        {!pending && mode === 'yolo' && <span className="ag-mode-detail"> · no tool approvals</span>}
      </span>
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

/** About how tall the mode menu is; with less room it scrolls. */
const MODE_MENU_H = 460;

/**
 * Approval-mode selector (ag-mode). Each mode maps to the CLI's own mode, shown on the right;
 * a mode the CLI lacks is greyed out with the reason. Yolo asks once before it switches. Drawn in the app
 * window, so the panel the composer sits in never cuts it off.
 */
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
  const label = PROVIDERS[provider].label;
  const curNative = info?.modes.find((r) => r.mode === cur)?.native;
  // Keyboard: focus starts on the current mode; arrow keys, Home and End move between the items.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[role=menuitemradio][aria-checked=true]')?.focus();
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === 'ArrowDown'
        ? i + 1
        : e.key === 'ArrowUp'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? -1
              : null;
    if (to === null || !items.length) return;
    e.preventDefault();
    items.at(to % items.length)?.focus();
  };
  return (
    <PortalPopover anchor={anchor} width={410} fit={MODE_MENU_H} onClose={onClose} className="ag-mode-pop">
      <div
        ref={root}
        className="ag-mode-menu"
        role="menu"
        aria-label="Approval mode"
        tabIndex={-1}
        onKeyDown={onKey}
        data-testid="mode-menu"
      >
        <div className="row ag-mode-hd">
          <span className="cap">Approval mode · this {inherit ? 'automation' : 'session'}</span>
          <span className="sp" />
          {!inherit && <span className="kbd">⇧⇥</span>}
        </div>
        {inherit && (
          <button
            type="button"
            className={`mi${inherit.on ? ' on' : ''}`}
            role="menuitemradio"
            aria-checked={inherit.on}
            onClick={inherit.onPick}
          >
            <Icon name="gear" size="s" />
            <div>
              <b className="sm">{APP_NAME} default</b>
              <div className="t3 xs">Follows Settings → Approvals</div>
            </div>
            <span className="m">
              {MODES[resolveDraftMode(null, undefined, def, info?.modes)].label}
              {inherit.on && (
                <div className="acc ag-mode-on">
                  <Icon name="check" size="s" />
                </div>
              )}
            </span>
          </button>
        )}
        {MODE_ORDER.map((m) => {
          const row = info?.modes.find((r) => r.mode === m);
          const off = row?.native === null;
          const on = m === cur && !inherit?.on;
          return (
            <button
              type="button"
              key={m}
              className={`mi${on ? ' on' : ''}${off ? ' off' : ''}`}
              role="menuitemradio"
              aria-checked={on}
              disabled={off}
              title={row?.note}
              onClick={() => !off && onPick(m)}
            >
              <Icon name={MODES[m].icon} size="s" />
              <div>
                <b className="sm">{MODES[m].label}</b>
                {m === def && !inherit && <span className="t3 xs"> default</span>}
                <div className="t3 xs">
                  {off ? (row?.note ?? `${label} has no such mode`) : MODES[m].desc}
                  {!off && row?.note ? ` · ${row.note}` : ''}
                  {row?.unverified ? ' · unverified over ACP' : ''}
                </div>
              </div>
              <span className="m">
                {off ? '—' : (row?.native ?? '')}
                {on && (
                  <div className="acc ag-mode-on">
                    <Icon name="check" size="s" />
                  </div>
                )}
              </span>
            </button>
          );
        })}
        <hr className="d" />
        <div className="t3 xs ag-mode-note">
          {curNative ? (
            <>
              {label} runs with <span className="mono">{curNative}</span>.{' '}
            </>
          ) : null}
          {inherit ? 'A change applies from the next run.' : 'A change applies from the next step.'} Your{' '}
          {label} config is never edited.
        </div>
        {!inherit && (
          <button
            type="button"
            className="mi ag-mode-def"
            role="menuitem"
            onClick={() => {
              onClose();
              overlays.openSettings('approvals');
            }}
          >
            <Icon name="gear" size="s" />
            <span className="sm">Default for new sessions</span>
            <span className="m row">
              {MODES[def].label}
              <Icon name="cd" size="s" />
            </span>
          </button>
        )}
      </div>
    </PortalPopover>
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
