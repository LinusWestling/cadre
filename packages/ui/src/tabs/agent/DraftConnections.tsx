import { canLaunchConnector } from '@aieditor/shared';
import { useState } from 'react';
import { ChoiceRow } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { useConnectors } from '../../domains/connectors/data.ts';
import { overlays } from '../../state/overlays.ts';

export function DraftConnections({
  names,
  change,
}: {
  names: string[] | undefined;
  change: (names: string[] | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn sm ghost"
        onClick={() => setOpen(true)}
        title={names?.join(', ') || 'Integrations'}
      >
        <Icon name="link" size="s" />
        Integrations{names ? ' · ' + names.length : ''}
      </button>
      {open && <ConnectionsPicker names={names} change={change} close={() => setOpen(false)} />}
    </>
  );
}
function ConnectionsPicker({
  names,
  change,
  close,
}: {
  names: string[] | undefined;
  change: (names: string[] | undefined) => void;
  close: () => void;
}) {
  const { connectors } = useConnectors();
  const available = connectors?.filter((c) => canLaunchConnector(c, 'chat')).map((c) => c.name) ?? [];
  const selected = names ?? available;
  return (
    <Modal
      title="Chat integrations"
      origin={null}
      size="s"
      onClose={() => close()}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={() => {
              close();
              overlays.openIntegrations();
            }}
          >
            Manage
          </button>
          <button type="button" className="btn" onClick={() => change(undefined)}>
            Use defaults
          </button>
          <button type="button" className="btn pri" onClick={() => close()}>
            Done
          </button>
        </>
      }
    >
      <div className="stack gap-2">
        {available.length === 0 && <span className="t2">No MCP connections enabled.</span>}
        {Array.from(new Set([...available, ...selected])).map((name) => (
          <ChoiceRow
            key={name}
            multi
            label={name + (available.includes(name) ? '' : ' · Unavailable')}
            on={selected.includes(name)}
            onClick={() =>
              change(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name])
            }
          />
        ))}
      </div>
    </Modal>
  );
}
