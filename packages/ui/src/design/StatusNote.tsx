import type { ReactNode } from 'react';
import { Dot } from './Dot.tsx';
import { Icon } from './Icon.tsx';

export function StatusNote({
  title,
  children,
  tone = 'info',
}: {
  title: ReactNode;
  children?: ReactNode;
  tone?: 'info' | 'busy' | 'ok' | 'warn' | 'error';
}) {
  return (
    <div className={`status-note ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'info' ? (
        <Icon name="help" />
      ) : (
        <Dot tone={tone === 'busy' ? 'run' : tone === 'error' ? 'err' : tone} />
      )}
      <div>
        <b>{title}</b>
        {children && <div className="t2 sm">{children}</div>}
      </div>
    </div>
  );
}
