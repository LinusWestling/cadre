import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon, Menu, PortalPopover } from '../../../design/index.ts';
import { stepCell, typedTime } from './model.ts';

/** The button every picker here opens from. */
function PickButton({
  label,
  value,
  icon,
  className,
  popup,
  children,
}: {
  label: string;
  value: string;
  icon?: string;
  className?: string;
  popup: 'menu' | 'dialog';
  /** What opens. Closing it hands the keyboard back to the button. */
  children: (anchor: HTMLElement, close: () => void) => ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`pill sm auto-pick${className ? ` ${className}` : ''}`}
        aria-label={`${label}: ${value}`}
        aria-haspopup={popup}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {icon && <Icon name={icon} size="s" />}
        <span className="ell">{value}</span>
        <Icon name="cd" size="s" />
      </button>
      {open && button.current && children(button.current, close)}
    </>
  );
}

/** One of a list. */
export function Pick<T extends string | number>({
  label,
  value,
  options,
  placeholder = '',
  icon,
  width = 160,
  onPick,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  /** Shown while the value is not one of the options. */
  placeholder?: string;
  icon?: string;
  width?: number;
  onPick: (value: T) => void;
}) {
  return (
    <PickButton
      label={label}
      value={options.find((o) => o.value === value)?.label ?? placeholder}
      {...(icon ? { icon } : {})}
      popup="menu"
    >
      {(anchor, close) => (
        <Menu
          anchor={anchor}
          width={width}
          label={label}
          onClose={close}
          items={options.map((o) => ({
            label: o.label,
            testid: `pick-${o.value}`,
            checked: o.value === value,
            run: () => onPick(o.value),
          }))}
        />
      )}
    </PickButton>
  );
}

/** Arrow keys between the cells of a picker, in rows of `columns`. Up from the first row leaves the grid. */
function useCells(columns: number, onLeave?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const cells = () => [...(ref.current?.querySelectorAll<HTMLElement>('.auto-cell') ?? [])];
  const enter = () => (cells().find((c) => c.ariaPressed === 'true') ?? cells()[0])?.focus();
  const onKeyDown = (e: KeyboardEvent) => {
    const all = cells();
    const from = all.indexOf(document.activeElement as HTMLElement);
    if (from < 0) return;
    const to = stepCell(from, e.key, columns, all.length);
    if (to === null) return;
    e.preventDefault();
    if (to < 0) onLeave?.();
    else all[to]?.focus();
  };
  return { ref, enter, onKeyDown };
}

function Cell({
  on,
  label,
  children,
  onPick,
}: {
  on: boolean;
  label: string;
  children: string;
  onPick: () => void;
}) {
  return (
    <button type="button" className="auto-cell" aria-label={label} aria-pressed={on} onClick={onPick}>
      {children}
    </button>
  );
}

/** Every month has these. */
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

export function DayPick({ value, onPick }: { value: number; onPick: (day: number) => void }) {
  return (
    <PickButton label="Day of month" value={String(value)} popup="dialog">
      {(anchor, close) => <DayGrid anchor={anchor} value={value} onPick={onPick} onClose={close} />}
    </PickButton>
  );
}

function DayGrid({
  anchor,
  value,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  value: number;
  onPick: (day: number) => void;
  onClose: () => void;
}) {
  return (
    <PortalPopover anchor={anchor} width={270} fit={170} onClose={onClose}>
      <Cells columns={7} label="Day of month">
        {MONTH_DAYS.map((day) => (
          <Cell
            key={day}
            on={day === value}
            label={`Day ${day}`}
            onPick={() => {
              onPick(day);
              onClose();
            }}
          >
            {String(day)}
          </Cell>
        ))}
      </Cells>
    </PortalPopover>
  );
}

/** Mounted once the popover has its place, so focus can start on the chosen cell. */
function Cells({ columns, label, children }: { columns: number; label: string; children: ReactNode }) {
  const { ref, enter, onKeyDown } = useCells(columns);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens
  useEffect(() => enter(), []);
  return (
    <div
      ref={ref}
      className="auto-cells"
      role="dialog"
      aria-label={label}
      style={{ '--columns': columns } as React.CSSProperties}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => two(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => two(i * 5));

export function TimePick({ value, onPick }: { value: string; onPick: (time: string) => void }) {
  return (
    <PickButton label="Time" value={value} className="num" popup="dialog">
      {(anchor, close) => (
        <PortalPopover anchor={anchor} width={250} fit={330} onClose={close}>
          <TimeBox value={value} onPick={onPick} onClose={close} />
        </PortalPopover>
      )}
    </PickButton>
  );
}

/** Pick an hour and a five-minute step, or type any minute. */
function TimeBox({
  value,
  onPick,
  onClose,
}: {
  value: string;
  onPick: (time: string) => void;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  const { ref, enter, onKeyDown } = useCells(6, () => field.current?.focus());
  const [hour = '08', minute = '00'] = value.split(':');
  useEffect(() => field.current?.select(), []);
  const pick = (time: string) => {
    setText(time);
    onPick(time);
  };
  return (
    <div role="dialog" aria-label="Time" className="auto-time">
      <input
        ref={field}
        className="auto-field"
        aria-label="Time, 24 hours"
        inputMode="numeric"
        maxLength={5}
        value={text}
        aria-invalid={!typedTime(text)}
        onChange={(e) => {
          const next = e.currentTarget.value;
          setText(next);
          const time = typedTime(next);
          if (time) onPick(time);
        }}
        onBlur={() => setText(value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            enter();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (typedTime(text)) onClose();
          }
        }}
      />
      <div ref={ref} onKeyDown={onKeyDown} role="presentation">
        <div className="auto-cap">Hour</div>
        <div className="auto-cells">
          {HOURS.map((h) => (
            <Cell key={h} on={h === hour} label={`Hour ${h}`} onPick={() => pick(`${h}:${minute}`)}>
              {h}
            </Cell>
          ))}
        </div>
        <div className="auto-cap">Minute</div>
        <div className="auto-cells">
          {MINUTES.map((m) => (
            <Cell
              key={m}
              on={m === minute}
              label={`Minute ${m}`}
              onPick={() => {
                pick(`${hour}:${m}`);
                onClose();
              }}
            >
              {m}
            </Cell>
          ))}
        </div>
      </div>
    </div>
  );
}
