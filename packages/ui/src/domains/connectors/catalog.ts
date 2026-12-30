import type { Connector } from '@aieditor/shared';
import { APP_NAME } from '@aieditor/shared';
import { type ConnectorDraft, EMPTY_DRAFT } from './logic.ts';

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  icon: string;
  setup?: Partial<ConnectorDraft>;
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
    description: 'Investigate exceptions and inspect stack traces.',
    icon: 'warn',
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
    setup: {
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      secrets: [{ key: 'Authorization', value: '', kept: false, prefix: 'Bearer ' }],
    },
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
  return { ...EMPTY_DRAFT, name: entry.id, transport: 'http', ...entry.setup };
}

export function installedEntry(entry: CatalogEntry, connectors: readonly Connector[]): Connector | undefined {
  return connectors.find(
    (c) => c.name.toLowerCase() === entry.id || (!!entry.setup?.url && c.url === entry.setup.url),
  );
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
