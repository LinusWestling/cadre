import { type ReactNode, useState } from 'react';
import { useConnectors, useTurnOn } from '../../../domains/connectors/data.ts';
import { IntegrationSetup } from '../../../domains/connectors/IntegrationSetup.tsx';
import { toolNeeds, toolOf } from '../../../domains/connectors/tools.ts';
import { useApp } from '../../../state/app.tsx';

/** Make an integration usable from where it is needed: turned on, connected, or given a new key. */
export function useToolSetup() {
  const { connectors } = useConnectors();
  const { toast } = useApp();
  const [turnOn, turning] = useTurnOn();
  const [setup, setSetup] = useState<{ name: string; ready: (name: string) => void }>();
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
    else setSetup({ name, ready });
    return false;
  };
  const dialog: ReactNode = setup && (
    <IntegrationSetup
      name={setup.name}
      onDone={(saved) => {
        setSetup(undefined);
        toast(`${toolOf(saved, connectors).label} connected.`);
        setup.ready(saved);
      }}
      onClose={() => setSetup(undefined)}
    />
  );
  return { connectors, prepare, dialog };
}
