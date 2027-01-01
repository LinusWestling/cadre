import { type ReactNode, useRef, useState } from 'react';
import { useConnectors, useTurnOn } from '../../../domains/connectors/data.ts';
import { IntegrationSetup } from '../../../domains/connectors/IntegrationSetup.tsx';
import { toolNeeds, toolOf } from '../../../domains/connectors/tools.ts';
import { useApp } from '../../../state/app.tsx';

/** Make an integration usable from where it is needed: turned on, connected, or given a new key. */
export function useToolSetup() {
  const { connectors } = useConnectors();
  const { toast } = useApp();
  const [turnOn, turning] = useTurnOn();
  const serial = useRef(0);
  const [setup, setSetup] = useState<{ id: number; name: string; ready: (name: string) => void }>();
  /** `ready` gets the name it is saved under. True when there is nothing to do. */
  const prepare = (name: string | undefined, ready: (name: string) => void): boolean => {
    const needs = toolNeeds(name, connectors);
    if (!name || !needs) return true;
    if (turning) return false;
    const off = needs === 'Turn on' && connectors?.find((c) => c.name === name);
    if (off)
      void turnOn(off).then((on) => {
        if (!on) return;
        toast(`${toolOf(name, connectors).label} is on.`);
        ready(name);
      });
    else setSetup({ id: ++serial.current, name, ready });
    return false;
  };
  const dialog: ReactNode = setup && (
    <IntegrationSetup
      key={setup.id}
      name={setup.name}
      onDone={(saved, enabled) => {
        setSetup((current) => (current === setup ? undefined : current));
        toast(`${toolOf(saved, connectors).label} ${enabled ? 'connected' : 'saved'}.`);
        if (enabled) setup.ready(saved);
      }}
      onClose={() => setSetup((current) => (current === setup ? undefined : current))}
    />
  );
  return { connectors, prepare, dialog };
}
