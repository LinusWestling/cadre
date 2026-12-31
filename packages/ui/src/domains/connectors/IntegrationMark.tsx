import type { Connector } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { connectorCatalog, entryOf } from './catalog.ts';
import './connectors.css';

const PATHS: Record<string, string> = {
  sentry: 'M3 19h4a5 5 0 0 0-3-4l2-3a9 9 0 0 1 5 7h4A13 13 0 0 0 8 9l4-7 10 17h-4',
  github:
    'M6 8v8m0-14a3 3 0 1 0 0 6 3 3 0 0 0 0-6M6 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 16V9q0-4-4-4h-2m3-3-3 3 3 3',
  posthog: 'M3 20h18M5 16v-6m7 6V4m7 12V8',
  linear: 'M4 13l7 7M4 8l12 12M6 5l13 13',
  figma:
    'M9 3h6a3 3 0 0 1 0 6H9a3 3 0 0 1 0-6zM9 9h3v6H9a3 3 0 0 1 0-6zM15 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM9 15h3v3a3 3 0 1 1-3-3z',
  context7: 'M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z',
  supabase: 'M13 2 4 14h7l-1 8 9-12h-7z',
  playwright: 'M3 4h18v12H3zM8 20h8M12 16v4',
  '21st': 'M12 3.5 14 10l6.5 2-6.5 2-2 6.5-2-6.5-6.5-2 6.5-2z',
};

/** A service's own mark; a server we do not know gets a plain link, work without a server an agent star. */
export function IntegrationMark({
  name,
  connectors,
  size,
}: {
  name: string | undefined;
  connectors: readonly Connector[] | undefined;
  size?: 's';
}) {
  const connector = connectors?.find((c) => c.name === name);
  const id = connector ? entryOf(connector)?.id : connectorCatalog.find((e) => e.id === name)?.id;
  const path = id && PATHS[id];
  return (
    <span className={size ? `cn-mark ${size}` : 'cn-mark'} data-brand={path ? id : undefined}>
      {path ? (
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d={path} />
        </svg>
      ) : (
        <Icon name={name ? 'link' : 'agent'} />
      )}
    </span>
  );
}
