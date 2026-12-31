import type { ReactNode } from 'react';
import { IconButton } from './controls.tsx';
import { Icon } from './Icon.tsx';

/** Panel title row (`.ph`): optional back button, the title, then `actions` on the right. */
export function PanelHeader({
  title,
  onBack,
  backLabel = 'Back',
  backTestId,
  actions,
  className,
}: {
  title: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  backTestId?: string;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `ph ${className}` : 'ph'}>
      {onBack && (
        <IconButton icon="cl" label={backLabel} size="s" ghost onClick={onBack} data-testid={backTestId} />
      )}
      <span className="ttl grow">{title}</span>
      {actions}
    </div>
  );
}

export function SettingsGroup({
  title,
  action,
  children,
}: {
  title: string;
  /** One control for the whole group, beside its title. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-group">
      {action ? (
        <div className="settings-group-hd">
          <h3>{title}</h3>
          {action}
        </div>
      ) : (
        <h3>{title}</h3>
      )}
      <div className="settings-surface">{children}</div>
    </section>
  );
}

/** One collapsible group: label, a short count, and a body that can retain editable state while closed. */
export function Disclosure({
  label,
  meta,
  warn,
  open,
  onToggle,
  children,
  testId,
  keepMounted = false,
}: {
  label: ReactNode;
  meta?: ReactNode;
  warn?: boolean;
  open: boolean;
  keepMounted?: boolean;
  onToggle: () => void;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className={`kn-g${open ? ' open' : ''}`}>
      <button type="button" className="it kn-gh" aria-expanded={open} onClick={onToggle} data-testid={testId}>
        <span className="sm grow">{label}</span>
        <span className={`xs ${warn ? 'warn-t' : 't3'}`}>{meta}</span>
        <Icon name={open ? 'cd' : 'cr'} size="s" />
      </button>
      {(open || keepMounted) && (
        <div className={open ? 'kn-gb' : undefined} hidden={!open}>
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * Centered empty / loading / error state (`.empty`, fills its positioned parent). `children` is the
 * small line of text; `title` an optional bigger line; `action` buttons below.
 */
export function Empty({
  children,
  tone = 't3',
  icon,
  iconTone,
  title,
  action,
  testId,
}: {
  children?: ReactNode;
  tone?: 't2' | 't3';
  icon?: string;
  /** Tint of the icon tile (default: accent). */
  iconTone?: 'warn' | 'bad';
  title?: ReactNode;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div className={`empty ${tone} sm`} data-testid={testId}>
      {icon && <Glyph icon={icon} tone={iconTone} />}
      {title && <div className="xl">{title}</div>}
      {children}
      {action && <div className="row mt-2">{action}</div>}
    </div>
  );
}

/** Icon on a tinted tile (`.glyph`): 52px, or 36px with `size="l"` (the dialog-header size). */
export function Glyph({ icon, tone, size }: { icon: string; tone?: 'warn' | 'bad'; size?: 'l' }) {
  return (
    <div className={['glyph', tone, size].filter(Boolean).join(' ')}>
      <Icon name={icon} />
    </div>
  );
}
