import { type PermissionRequest, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { useEffect } from 'react';
import { Icon } from '../../design/Icon.tsx';
import {
  PermissionButtons,
  usePermissionAnswer,
} from '../../domains/sessions/components/PermissionButtons.tsx';
import { permissionActions } from '../../domains/sessions/logic.ts';

const HEAD: Record<PermissionRequest['kind'], string> = {
  shell: 'wants to run a command',
  network: 'wants to use the network',
  'outside-repo': 'wants to work outside the repository',
  edit: 'wants to edit files',
  mcp: 'wants to use a tool',
  spawn: 'wants to start a new session',
  question: 'has a question',
  other: 'needs your permission',
};

const CHIP: Partial<Record<PermissionRequest['kind'], { icon: string; label: string; cls: string }>> = {
  network: { icon: 'globe', label: 'network', cls: 'warn' },
  'outside-repo': { icon: 'folder', label: 'outside repo', cls: 'warn' },
  shell: { icon: 'term', label: 'shell', cls: '' },
  edit: { icon: 'edit', label: 'edit', cls: '' },
};

/**
 * Permission prompt (ag-perm). Shell, network and anything outside the repo asks (D9).
 * Keyboard: ⌘⏎ allow once, ⌘⌫ deny (only for the first card on screen).
 */
export function PermissionCard({
  req,
  provider,
  cwdLabel,
  subagent,
  keys,
  onDenyWithNote,
}: {
  req: PermissionRequest;
  provider: ProviderId;
  cwdLabel: string;
  /** Title of the sub-agent that asks; absent when the session itself does. */
  subagent?: string | undefined;
  /** This card takes ⌘⏎ / ⌘⌫. */
  keys: boolean;
  /** Deny, then let the user tell the agent why in the composer. */
  onDenyWithNote?: () => void;
}) {
  const { answer, busy } = usePermissionAnswer(req);
  const { allowKey, denyKey } = permissionActions(req);

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void answer(allowKey);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        void answer(denyKey);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (req.detail.tool === 'switch_mode') {
    // Plan approval: the CLI's own wording ("Yes, and auto-accept edits", "No, keep planning").
    return (
      <div className="tc ask" data-testid="permission-card">
        <div className="h">
          <span className="dot wait" />
          <span className="ttl">{PROVIDERS[provider].label} is ready to leave Plan mode</span>
          <span className="sp" />
          <span className="chip">
            <Icon name="read" size="s" />
            plan
          </span>
        </div>
        <div className="bd stack gap-3">
          <div className="t2 sm">{req.title} Nothing has been changed yet; the plan is above.</div>
          <PermissionButtons req={req} answer={answer} busy={busy} layout="inline" />
        </div>
      </div>
    );
  }
  const chip = CHIP[req.kind];
  const command = req.detail.command;
  const what = command
    ? `Runs in ${cwdLabel}.`
    : req.detail.url
      ? `Fetches ${req.detail.url}.`
      : req.detail.paths?.length && !req.detail.paths.every((p) => req.title.includes(p))
        ? `Touches ${req.detail.paths.join(', ')}.`
        : '';
  return (
    <div className="tc ask" data-testid="permission-card">
      <div className="h">
        <span className="dot wait" />
        <span className="ttl">
          {subagent ? `Sub-agent “${subagent}”` : PROVIDERS[provider].label} {HEAD[req.kind]}
        </span>
        <span className="sp" />
        {chip && (
          <span className={`chip ${chip.cls}`}>
            <Icon name={chip.icon} size="s" />
            {chip.label}
          </span>
        )}
      </div>
      {command ? <div className="cmd">{command}</div> : null}
      <div className={`bd stack gap-3${command ? ' ag-bt0' : ''}`}>
        <div className="t2 sm">
          {!command && <span className="mono">{req.title}</span>}
          {!command && what ? ' · ' : ''}
          {command && req.title !== command ? `“${req.title}” ` : ''}
          {what}
        </div>
        <PermissionButtons
          req={req}
          answer={answer}
          busy={busy}
          layout="inline"
          onDenyWithNote={onDenyWithNote}
        />
      </div>
    </div>
  );
}
