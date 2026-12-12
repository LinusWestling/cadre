import { type DevServerConfig, REPO_CONFIG_DIR } from '@aieditor/shared';
import { useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import { addRow, patchRow, removeRow, toConfigs, toRows } from './runConfigRows.ts';

/** pv-dev-config: edit `.<APP_NAME>/run.json`. Env vars and cwd are preserved as-is. */
export function RunConfigModal({
  initial,
  onSave,
  onClose,
  canSave,
}: {
  initial: DevServerConfig[];
  onSave: (c: DevServerConfig[]) => void;
  onClose: () => void;
  canSave: boolean;
}) {
  const [rows, setRows] = useState(() => toRows(initial));
  const set = (key: number, patch: Partial<DevServerConfig>) => setRows((r) => patchRow(r, key, patch));
  const valid = rows.every(
    ({ cfg: r }) => r.name.trim() && r.command.trim() && r.port >= 1 && r.port <= 65535,
  );
  const save = () => onSave(toConfigs(rows));
  return (
    <Modal
      title={
        <>
          Run configurations <span className="chip mono">{REPO_CONFIG_DIR}/run.json</span>
        </>
      }
      size="xl"
      onClose={onClose}
      testId="dev-config-modal"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn pri ${valid && canSave ? '' : 'dis'}`}
            onClick={() => valid && canSave && save()}
          >
            Save
          </button>
        </>
      }
    >
      <div className="t3 xs pv-runcfg">
        <span>Name</span>
        <span>Command</span>
        <span>Port</span>
        <span />
      </div>
      {rows.map(({ key, cfg: r }) => (
        <div key={key} className="pv-runcfg">
          <label className="in">
            <input
              className="bare grow"
              value={r.name}
              onChange={(e) => set(key, { name: e.target.value })}
              aria-label="Name"
            />
          </label>
          <label className="in mono">
            <input
              className="bare grow"
              value={r.command}
              onChange={(e) => set(key, { command: e.target.value })}
              aria-label="Command"
            />
          </label>
          <label className="in mono">
            <input
              className="bare grow"
              value={r.port || ''}
              inputMode="numeric"
              onChange={(e) => set(key, { port: Number(e.target.value.replace(/\D/g, '')) })}
              aria-label="Port"
            />
          </label>
          <IconButton
            icon="trash"
            label="Remove"
            size="s"
            ghost
            onClick={() => setRows((x) => removeRow(x, key))}
          />
        </div>
      ))}
      <div>
        <button
          type="button"
          className="btn sm ghost"
          onClick={() => setRows((r) => addRow(r, { id: '', name: '', command: '', port: 3000 }))}
        >
          <Icon name="plus" size="s" />
          Add configuration
        </button>
      </div>
      <div className="t3 xs">Agents can read this file; starting a server from an agent still asks you.</div>
    </Modal>
  );
}
