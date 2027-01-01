import { type ButtonHTMLAttributes, type ReactNode, type Ref, useLayoutEffect, useRef } from 'react';
import { Icon } from './Icon.tsx';
import { reducedMotion, settle } from './motion.ts';

interface ChoiceProps {
  on: boolean;
  onChange: (on: boolean) => void;
  /** Accessible name; there is no visible text inside the control. */
  label: string;
  disabled?: boolean;
  testId?: string;
}

/** On/off switch (`.tog`); `size="s"` is the compact one. */
export function Toggle({
  on,
  onChange,
  label,
  disabled,
  size,
  testId,
  showLabel,
}: ChoiceProps & { size?: 's'; showLabel?: boolean }) {
  const track = `tog${on ? ' on' : ''}${size ? ` ${size}` : ''}`;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={showLabel ? 'toggle-row' : track}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-testid={testId}
    >
      {showLabel && (
        <>
          <span>{label}</span>
          <span className={track} aria-hidden />
        </>
      )}
    </button>
  );
}

/** Under a switch whose save failed: refused and back where it was, or without an answer. */
export function SwitchFailed({ failed }: { failed: 'refused' | 'unconfirmed' | undefined }) {
  return failed ? (
    <span className="warn-t xs" role="alert" data-testid="switch-failed">
      {failed === 'refused'
        ? 'Could not save. Switched back.'
        : 'No answer from the computer. Check this switch once you are connected.'}
    </span>
  ) : null;
}

/** Checkbox in the wireframe look (`.chk`), keyboard operable. */
export function Checkbox({ on, onChange, label, disabled, testId }: ChoiceProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: the wireframe checkbox is a styled button, as it was in review/Modal.tsx Chk
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      className={`chk${on ? ' on' : ''}`}
      style={{ background: on ? undefined : 'transparent' }}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-testid={testId}
    />
  );
}

/**
 * A selectable row (`.choice`): radio or checkbox mark, a label, an optional description and trailing
 * content (a chip). The whole row is the button; for a list of options to pick from.
 */
export function ChoiceRow({
  on,
  onClick,
  multi,
  label,
  description,
  trailing,
  title,
  disabled,
  testId,
}: {
  on: boolean;
  onClick: () => void;
  /** Checkbox mark (any number); otherwise a radio mark (one of them). */
  multi?: boolean;
  label: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
  title?: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox, both take aria-checked
    <button
      type="button"
      role={multi ? 'checkbox' : 'radio'}
      aria-checked={on}
      className={`choice${on ? ' on' : ''}`}
      title={title}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <span className={`${multi ? 'chk' : 'radio'}${on ? ' on' : ''}`} aria-hidden="true" />
      <span className="choice-txt">
        <span className="choice-lbl">{label}</span>
        {description ? <span className="choice-desc">{description}</span> : null}
      </span>
      {trailing}
    </button>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: string;
  title?: string;
  disabled?: boolean;
  testid?: string;
}

/** One-of-n switch (`.seg`) as a labelled group of pressed/unpressed buttons. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  size,
  className,
  testId,
}: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  size?: 's' | 'navigation';
  className?: string;
  testId?: string;
}) {
  const source = useRef<DOMRect | null>(null);
  const target = useRef<HTMLButtonElement>(null);
  // Slide only the selected surface so label text never stretches.
  // biome-ignore lint/correctness/useExhaustiveDependencies: wait for the owner to commit the new selection
  useLayoutEffect(() => {
    const from = source.current,
      button = target.current;
    source.current = null;
    if (
      !from ||
      !button?.animate ||
      reducedMotion() ||
      !document.documentElement.hasAttribute('data-pointer')
    )
      return;
    const to = button.getBoundingClientRect();
    if (!to.width || Math.abs(from.top - to.top) > 4) return;
    const dx = from.left - to.left;
    if (!dx) return;
    const motion = button.animate(
      [{ transform: `translateX(${dx}px) scaleX(${from.width / to.width})` }, { transform: 'none' }],
      { pseudoElement: '::before', duration: 245, easing: settle },
    );
    return () => motion.cancel();
  }, [value]);
  const cls = ['seg', size, className].filter(Boolean).join(' ');
  return (
    <fieldset disabled={disabled} aria-label={ariaLabel} className={cls} data-testid={testId}>
      {options.map((o) => (
        <button
          type="button"
          key={o.value}
          ref={value === o.value ? target : undefined}
          className={value === o.value ? 'on' : undefined}
          aria-pressed={value === o.value}
          disabled={o.disabled}
          title={o.title}
          onClick={(e) => {
            source.current =
              e.detail && value !== o.value ? (target.current?.getBoundingClientRect() ?? null) : null;
            onChange(o.value);
          }}
          data-testid={o.testid}
        >
          {o.icon && <Icon name={o.icon} size={size === 'navigation' ? undefined : 's'} />}
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

/** Icon-only `.btn.icon`. `label` is required: it becomes aria-label and the tooltip. */
export function IconButton({
  icon,
  label,
  ghost,
  size,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  /** Passed to the button (React 19 ref-as-prop), e.g. as a Menu anchor. */
  ref?: Ref<HTMLButtonElement>;
  icon: string;
  label: string;
  ghost?: boolean;
  size?: 's';
}) {
  const cls = ['btn icon', ghost && 'ghost', size && 'sm', className].filter(Boolean).join(' ');
  return (
    <button type="button" title={label} {...rest} aria-label={label} className={cls}>
      <Icon name={icon} size={size} />
    </button>
  );
}
