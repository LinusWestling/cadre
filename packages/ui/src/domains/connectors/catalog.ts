import type { Connector } from '@aieditor/shared';
import { APP_NAME, connectorEndpoint } from '@aieditor/shared';
import { type ConnectorDraft, draftOf, EMPTY_DRAFT } from './logic.ts';

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  /** What the service calls the key it asks for. */
  keyLabel?: string;
  setup?: Partial<ConnectorDraft>;
}

function tokenServer(url: string, prefix = 'Bearer '): Partial<ConnectorDraft> {
  return { transport: 'http', url, secrets: [{ key: 'Authorization', value: '', kept: false, prefix }] };
}

export const connectorCatalog: readonly CatalogEntry[] = [
  {
    id: 'linear',
    name: 'Linear',
    description: 'Issues, projects and sprints',
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'Frames, components and variables',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description: 'Errors, traces and releases',
    keyLabel: 'API token',
    setup: tokenServer('https://mcp.sentry.dev/mcp', 'Sentry-Bearer '),
  },
  {
    id: 'posthog',
    name: 'PostHog',
    description: 'Funnels, trends and experiments',
    keyLabel: 'Personal API key',
    setup: tokenServer('https://mcp.posthog.com/mcp'),
  },
  {
    id: 'context7',
    name: 'Context7',
    description: 'Library docs and examples',
    setup: { transport: 'http', url: 'https://mcp.context7.com/mcp' },
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Pull requests, issues and code',
    keyLabel: 'Access token',
    setup: tokenServer('https://api.githubcopilot.com/mcp/'),
  },
  {
    id: 'supabase',
    name: 'Supabase',
    description: 'Tables, migrations and logs',
  },
  {
    id: 'playwright',
    name: 'Playwright',
    description: 'Browser pages and tests',
    setup: { transport: 'stdio', command: 'npx -y @playwright/mcp@latest' },
  },
  {
    id: '21st',
    name: '21st.dev',
    description: 'UI components and examples',
    keyLabel: 'API key',
    setup: {
      transport: 'http',
      url: 'https://21st.dev/api/mcp',
      secrets: [{ key: 'x-api-key', value: '', kept: false }],
    },
  },
];

export function catalogDraft(entry: CatalogEntry): ConnectorDraft {
  return {
    ...EMPTY_DRAFT,
    name: entry.id,
    transport: 'http',
    ...entry.setup,
    secrets: entry.setup?.secrets?.map((row) => ({ ...row })) ?? [],
  };
}

export function endpointEntry(url?: string) {
  const endpoint = connectorEndpoint(url);
  return endpoint
    ? connectorCatalog.find((entry) => connectorEndpoint(entry.setup?.url) === endpoint)
    : undefined;
}

/** Recover curated header formatting only for the actual endpoint, never from a user-defined name. */
export function catalogEditDraft(connector: Connector): ConnectorDraft {
  const draft = draftOf(connector);
  const defaults = endpointEntry(draft.url)?.setup?.secrets;
  if (!defaults || draft.transport !== 'http') return draft;
  for (const row of draft.secrets) {
    const prefix = defaults.find((field) => field.key.toLowerCase() === row.key.toLowerCase())?.prefix;
    if (prefix) row.prefix = prefix;
  }
  return draft;
}

export function installedEntry(entry: CatalogEntry, connectors: readonly Connector[]): Connector | undefined {
  return connectors.find((c) => entryOf(c) === entry);
}

/** The service behind a connected server, for its name and mark. */
export function entryOf(connector: Pick<Connector, 'name' | 'url'>): CatalogEntry | undefined {
  return connectorCatalog.find((entry) => {
    const known = endpointEntry(connector.url);
    return known ? known === entry : connector.name.toLowerCase() === entry.id;
  });
}

export function connectorSetupPrompt(service?: string): string {
  return `Help me connect ${service ?? '[service name]'} via MCP in ${APP_NAME}. Check for an existing connection, find the official MCP setup instructions and use the ${APP_NAME} add_connector tool to prepare a configuration for my review. Ask me for the service name if I haven’t replaced the placeholder, or for any other setup details you need. Include only credential names in the proposal. I’ll enter credential values in ${APP_NAME}’s setup review.`;
}
