import { useCallback, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Menu } from '../../design/Popover.tsx';
import { useApp } from '../../state/app.tsx';

type Props = { disabled?: boolean } & (
  | { filter: true; value?: string; onChange: (value: string | undefined) => void }
  | { filter?: false; value: string; onChange: (value: string) => void }
);

export function RepoPicker(props: Props) {
  const { repos = [], labelOf } = useApp();
  const [anchor, open] = useState<HTMLButtonElement>();
  const close = useCallback(() => open(undefined), []);
  const options = [
    { id: '', label: 'No repository' },
    ...repos.filter((r) => !r.hidden || r.id === props.value).map((r) => ({ id: r.id, label: labelOf(r) })),
  ];
  const label =
    props.value === undefined
      ? 'All repositories'
      : (options.find((o) => o.id === props.value)?.label ?? 'Unknown repository');
  const select = (id: string) => () => props.onChange(id);
  const items = options.map((o) => ({
    label: o.label,
    icon: props.value === o.id ? 'check' : undefined,
    run: select(o.id),
  }));
  if (props.filter)
    items.unshift({
      label: 'All repositories',
      icon: props.value === undefined ? 'check' : undefined,
      run: () => props.onChange(undefined),
    });
  return (
    <>
      <button
        className={props.filter ? 'btn ghost plan-filter' : 'plan-input plan-link'}
        type="button"
        disabled={props.disabled}
        aria-expanded={!!anchor}
        aria-haspopup="menu"
        aria-label={(props.filter ? 'Filter by repository' : 'Repository') + ' · ' + label}
        onClick={(e) => open(anchor ? undefined : e.currentTarget)}
      >
        <span className="ell">{label}</span>
        <Icon name="cd" size="s" />
      </button>
      {anchor && <Menu anchor={anchor} items={items} onClose={close} />}
    </>
  );
}
