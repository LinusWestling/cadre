import type { Connector } from '@aieditor/shared';
import type { Ref } from 'react';
import { Icon, Menu, type MenuItem } from '../../../design/index.ts';
import { connectorCatalog, installedEntry } from '../../../domains/connectors/catalog.ts';
import { IntegrationMark } from '../../../domains/connectors/IntegrationMark.tsx';
import { toolNeeds, toolOf } from '../../../domains/connectors/tools.ts';

/** The integration a run starts with, in the prompt box. */
export function IntegrationPill({
  ref,
  name,
  connectors,
  open,
  onOpen,
}: {
  ref: Ref<HTMLButtonElement>;
  name: string | undefined;
  connectors: readonly Connector[] | undefined;
  open: boolean;
  onOpen: () => void;
}) {
  const needs = toolNeeds(name, connectors);
  return (
    <button
      ref={ref}
      type="button"
      className={`pill sm auto-tool${name ? ' set' : ''}${needs ? ' needs' : ''}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onOpen}
      data-testid="automation-integration"
    >
      {name ? (
        <>
          <IntegrationMark name={name} connectors={connectors} size="s" />
          <span className="ell">
            {toolOf(name, connectors).label}
            {needs && ` · ${needs}`}
          </span>
        </>
      ) : (
        <>
          <Icon name="plus" size="s" />
          Integration
        </>
      )}
      <Icon name="cd" size="s" />
    </button>
  );
}

export function IntegrationMenu({
  anchor,
  name,
  connectors,
  onPick,
  onSetup,
  onClose,
}: {
  anchor: HTMLElement | null;
  name: string | undefined;
  connectors: readonly Connector[];
  onPick: (name: string | undefined) => void;
  /** Picked, but it has to be connected, turned on or given a new key first. */
  onSetup: (name: string) => void;
  onClose: () => void;
}) {
  const items: MenuItem[] = connectors.map((c, i) => {
    const needs = toolNeeds(c.name, connectors);
    return {
      label: toolOf(c.name, connectors).label,
      testid: `integration-${c.name}`,
      mark: <IntegrationMark name={c.name} connectors={connectors} size="s" />,
      checked: c.name === name,
      ...(needs ? { hint: needs } : {}),
      ...(i ? {} : { heading: 'The agent uses this first. It can still use the others.' }),
      run: () => (needs ? onSetup(c.name) : onPick(c.name)),
    };
  });
  items.push({
    label: 'None',
    testid: 'integration-none',
    icon: 'x',
    checked: !name,
    run: () => onPick(undefined),
  });
  connectorCatalog
    .filter((entry) => !installedEntry(entry, connectors))
    .forEach((entry, i) => {
      items.push({
        label: entry.name,
        testid: `connect-${entry.id}`,
        mark: <IntegrationMark name={entry.id} connectors={undefined} size="s" />,
        ...(i ? {} : { divider: true, heading: 'Connect another' }),
        run: () => onSetup(entry.id),
      });
    });
  return <Menu anchor={anchor} width={300} items={items} onClose={onClose} testId="integration-menu" />;
}
