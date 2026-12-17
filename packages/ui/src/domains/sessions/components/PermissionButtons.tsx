import type { PermissionRequest } from '@aieditor/shared';
import { useState } from 'react';
import { toastError } from '../../../api/action.ts';
import { useApp } from '../../../state/app.tsx';
import { permissionActions, phoneAnswers } from '../logic.ts';

/**
 * Answer a permission request (permission.respond). `busy` stays set after a successful answer: the request
 * leaves the list and its card unmounts, so a second click can't send another answer meanwhile. `answer`
 * resolves true once the daemon took it.
 */
export function usePermissionAnswer(req: PermissionRequest): {
  answer: (optionId: string | undefined, note?: boolean) => Promise<boolean>;
  busy: boolean;
} {
  const { api, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const answer = async (optionId: string | undefined, note = false) => {
    if (!optionId || busy) return false;
    setBusy(true);
    try {
      await api.call('permission.respond', { requestId: req.id, optionId, ...(note ? { note } : {}) });
      return true;
    } catch (e) {
      toastError(e, toast);
      setBusy(false);
      return false;
    }
  };
  return { answer, busy };
}

/**
 * The answer buttons of a permission request, from `permissionActions` (one wording on desktop and phone,
 * including plan approval). `inline`: the desktop card's row, allow choices left and deny right, with key
 * hints (`hints={false}` where the keys are not bound). `stack`: the phone's deny and allow side by side, the
 * rest full width below.
 */
export function PermissionButtons({
  req,
  answer,
  busy,
  layout,
  hints = true,
  short = false,
  onDenyWithNote,
}: {
  req: PermissionRequest;
  answer: (optionId: string | undefined, note?: boolean) => Promise<boolean>;
  busy: boolean;
  layout: 'inline' | 'stack';
  /** Show the ⌘⏎ / ⌘⌫ key hints (inline layout). */
  hints?: boolean;
  /** Only deny and allow once, where the request offers both (stack layout). */
  short?: boolean;
  /** Deny, then let the user tell the agent why. */
  onDenyWithNote?: (() => void) | undefined;
}) {
  const { actions } = permissionActions(req);
  // Only a denial that went through: after an error the request is still open.
  const denyWithNote = async (optionId: string) => {
    if (await answer(optionId, true)) onDenyWithNote?.();
  };
  if (layout === 'stack') {
    const { pair, rest } = phoneAnswers(actions);
    const deny = pair[0];
    const big = (a: (typeof actions)[number], cls: string) => (
      <button
        type="button"
        key={a.optionId}
        disabled={busy}
        className={`btn lg ${cls}`}
        onClick={() => answer(a.optionId)}
      >
        {a.label}
      </button>
    );
    if (!deny)
      return (
        <div className="pa">
          {rest.map((a) => big(a, a.primary ? 'block pri' : a.quiet ? 'block ghost' : 'block'))}
        </div>
      );
    return (
      <div className="pa">
        <div className="pa-pair">{pair.map((a) => big(a, a.primary ? 'pri' : ''))}</div>
        {!short && (
          <div className="pa-more">
            {onDenyWithNote && (
              <button
                type="button"
                className="btn lg ghost"
                disabled={busy}
                onClick={() => denyWithNote(deny.optionId)}
              >
                Deny and say why
              </button>
            )}
            {rest.map((a) => big(a, 'ghost'))}
          </div>
        )}
      </div>
    );
  }
  const button = (a: (typeof actions)[number]) => (
    <button
      key={a.optionId}
      type="button"
      className={`btn${a.primary ? ' pri' : a.quiet ? ' ghost' : ''}`}
      disabled={busy}
      onClick={() => answer(a.optionId)}
    >
      {a.label}
      {hints && a.key && (
        <>
          {' '}
          <span className="k">{a.key}</span>
        </>
      )}
    </button>
  );
  const deny = actions.filter((a) => a.side === 'deny');
  const withNote = onDenyWithNote ? deny.find((a) => a.denyOnce) : undefined;
  return (
    <div className="acts">
      {actions.filter((a) => a.side === 'allow').map(button)}
      <span className="sp" />
      {withNote && (
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => denyWithNote(withNote.optionId)}
        >
          Deny with note…
        </button>
      )}
      {deny.map(button)}
    </div>
  );
}
