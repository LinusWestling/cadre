import { type ReactNode, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { Checkbox, IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Menu } from '../../../design/Popover.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import { type Criterion, copyPrompt } from '../task.ts';

/** Context actions never share the verification control's click handler. */
export function TaskCriterion({
  criterion,
  phone,
  busy,
  onToggle,
  prefix,
}: {
  criterion: Criterion;
  phone?: boolean;
  busy?: boolean;
  onToggle?: () => void;
  prefix?: ReactNode;
}) {
  const { toast } = useApp();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [expanded, setExpanded] = useState(false);
  const [copy] = useAction(async () => {
    await copyPrompt(criterion, navigator.clipboard);
    toast('Prompt copied', 'info');
  });
  const close = () => setMenu(undefined);
  const { text, met, evidence } = criterion;
  return (
    <div
      className="task-criterion"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
        event.stopPropagation();
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        setMenu({ x: bounds.left + 18, y: bounds.bottom });
      }}
    >
      {prefix ??
        (onToggle ? (
          <Checkbox
            on={met}
            label={`${met ? 'Unverify' : 'Verify'} ${text}`}
            disabled={busy}
            onChange={onToggle}
          />
        ) : (
          <Icon name={met ? 'check' : 'clock'} size="s" />
        ))}
      <div className="grow">
        {evidence ? (
          <>
            <button
              type="button"
              className="bare task-evidence"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <span className="grow">
                <span className="pre-wrap">{text}</span>
                {!expanded && <span className="ell t2 sm">{evidence}</span>}
              </span>
              <Icon name={expanded ? 'cu' : 'cd'} size="s" />
            </button>
            {expanded && <div className="task-proof t2 sm pre-wrap">{evidence}</div>}
          </>
        ) : (
          <span className="pre-wrap">{text}</span>
        )}
      </div>
      <IconButton
        icon={phone ? 'copy' : 'more'}
        label={phone ? 'Copy prompt' : 'Criterion actions'}
        aria-description={text}
        ghost
        size="s"
        aria-haspopup={phone ? undefined : 'menu'}
        onClick={(e) => {
          if (phone) return void copy();
          const rect = e.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom });
        }}
      />
      {menu &&
        (phone ? (
          <Sheet title="Criterion" onClose={close}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                close();
                void copy();
              }}
            >
              Copy prompt
            </button>
          </Sheet>
        ) : (
          <Menu
            at={menu}
            width={176}
            items={[{ label: 'Copy prompt', icon: 'copy', run: () => void copy() }]}
            onClose={close}
          />
        ))}
    </div>
  );
}
