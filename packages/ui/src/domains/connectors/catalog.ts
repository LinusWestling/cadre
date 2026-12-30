import type { Connector } from '@aieditor/shared';
import { APP_NAME, connectorEndpoint } from '@aieditor/shared';
import { type ConnectorDraft, draftOf, EMPTY_DRAFT } from './logic.ts';

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  icon: string;
  setup?: Partial<ConnectorDraft>;
}

function tokenServer(url: string, prefix = 'Bearer '): Partial<ConnectorDraft> {
  return { transport: 'http', url, secrets: [{ key: 'Authorization', value: '', kept: false, prefix }] };
}

export const connectorCatalog: readonly CatalogEntry[] = [
  {
    id: 'linear',
    name: 'Linear',
    description: 'Find issues, update projects and plan the next sprint.',
    icon: 'check',
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'Bring frames, components and variables into chat.',
    icon: 'shape',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description:
      'Investigate exceptions and inspect stack traces. Use a Sentry API token for MCP. Scheduled issue polling has separate access.',
    icon: 'warn',
    setup: tokenServer('https://mcp.sentry.dev/mcp', 'Sentry-Bearer '),
  },
  {
    id: 'posthog',
    name: 'PostHog',
    description:
      'Explore funnels, trends and experiments. Use a personal API key with the MCP Server preset.',
    icon: 'gauge',
    setup: tokenServer('https://mcp.posthog.com/mcp'),
  },
  {
    id: 'context7',
    name: 'Context7',
    description: 'Look up library documentation and code examples.',
    icon: 'read',
    setup: { transport: 'http', url: 'https://mcp.context7.com/mcp' },
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Review pull requests, manage issues and browse code.',
    icon: 'branch',
    setup: tokenServer('https://api.githubcopilot.com/mcp/'),
  },
  {
    id: 'supabase',
    name: 'Supabase',
    description: 'Inspect tables, migrations and project logs.',
    icon: 'bolt',
  },
  {
    id: 'playwright',
    name: 'Playwright',
    description: 'Inspect a page and test browser interactions.',
    icon: 'monitor',
    setup: { transport: 'stdio', command: 'npx -y @playwright/mcp@latest' },
  },
  {
    id: '21st',
    name: '21st.dev',
    description: 'Find UI components and examples.',
    icon: 'shape',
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
  return connectors.find((c) => {
    const known = endpointEntry(c.url);
    return known ? known.id === entry.id : c.name.toLowerCase() === entry.id;
  });
}

export function matchesIntegration(query: string, ...text: string[]): boolean {
  const haystack = text.join(' ').toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function connectorSetupPrompt(service?: string): string {
  return `Help me connect ${service ?? '[service name]'} via MCP in ${APP_NAME}. Check for an existing connection, find the official MCP setup instructions and use the ${APP_NAME} add_connector tool to prepare a configuration for my review. Ask me for the service name if I haven’t replaced the placeholder, or for any other setup details you need. Include only credential names in the proposal. I’ll enter credential values in ${APP_NAME}’s setup review.`;
}
