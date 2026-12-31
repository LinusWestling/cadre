import type { ComponentProps } from 'react';
import { Icon, Orb } from '../../../design/index.ts';
import type { RunStatus } from './model.ts';

export function Pick({ children, ...props }: ComponentProps<'select'>) {
  return (
    <span className="auto-pick">
      <select {...props}>{children}</select>
      <Icon name="cd" size="s" />
    </span>
  );
}

export function StatusMark({ status }: { status: RunStatus }) {
  return (
    <span className="auto-status" data-tone={status.tone}>
      <Orb shape={status.shape} />
      {status.label}
    </span>
  );
}

/** A write that failed, beside what it could not write. */
export function NotSaved({
  children,
  reason,
  onRetry,
}: {
  children: string;
  reason: string;
  onRetry: () => void;
}) {
  return (
    <div className="auto-error" role="alert">
      <span className="grow">
        {children} <span className="t2">{reason}</span>
      </span>
      <button type="button" className="btn sm" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
