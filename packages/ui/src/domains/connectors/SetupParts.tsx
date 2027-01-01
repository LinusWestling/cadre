import type { ConnectorCheck } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import type { TestedSave } from './useTestedSave.ts';

export function SetupFailure({ check, saveFailed }: { check: ConnectorCheck | null; saveFailed: boolean }) {
  if (saveFailed)
    return (
      <div className="cn-check bad" role="alert">
        Couldn’t save integration.
      </div>
    );
  if (!check || check.ok) return null;
  return (
    <div className="cn-check bad" role="alert" data-testid="connector-check">
      <div className="cn-check-txt">
        <b>{check.message}</b>
        {check.hint && <span>{check.hint}</span>}
      </div>
    </div>
  );
}

/** Cancel and the one button that tests and saves. `lead` sits at the other end. */
export function SetupFooter({
  form,
  label,
  setup: { phase, check, saveFailed },
  signIn,
  disabled = false,
  lead,
  onClose,
}: {
  form: string;
  label: string;
  setup: TestedSave;
  /** The server only wants a sign-in, which the agent does. */
  signIn: boolean;
  disabled?: boolean;
  lead?: ((disabled: boolean) => React.ReactNode) | undefined;
  onClose: () => void;
}) {
  return (
    <>
      {lead?.(phase === 'saving')}
      <span className="sp" />
      <button type="button" className="btn" disabled={phase === 'saving'} onClick={onClose}>
        Cancel
      </button>
      <button
        type="submit"
        form={form}
        className="btn pri"
        disabled={disabled || phase !== 'idle'}
        aria-busy={phase !== 'idle'}
        data-testid="connector-save"
      >
        {phase === 'testing'
          ? 'Connecting…'
          : phase === 'saving'
            ? 'Saving…'
            : signIn
              ? 'Save anyway'
              : saveFailed || (check && !check.ok)
                ? 'Retry'
                : label}
      </button>
    </>
  );
}

export function SetupInChat({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button type="button" className="btn ghost" onClick={onClick} disabled={disabled}>
      <Icon name="agent" size="s" />
      Use chat
    </button>
  );
}
