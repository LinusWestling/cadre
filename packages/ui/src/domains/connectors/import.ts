import { type Connector, connectorEndpoint, HUB_MCP_NAME, type McpImportDraft } from '@aieditor/shared';
import { type ConnectorDraft, EMPTY_DRAFT } from './logic.ts';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function importConflicts(incoming: McpImportDraft, installed: Connector[]): Connector[] {
  const endpoint = connectorEndpoint(incoming.url);
  return installed.filter(
    (c) =>
      sameName(c.name, incoming.name) ||
      incoming.matchingServers.includes(c.name) ||
      (!!endpoint && connectorEndpoint(c.url) === endpoint),
  );
}

export function importDraft(
  incoming: McpImportDraft,
  installed: Connector[],
  rename: boolean,
): ConnectorDraft {
  let name = incoming.name;
  if (rename) {
    const base = name.slice(0, 55);
    name = `${base}-copy`;
    let i = 2;
    while (installed.some((c) => sameName(c.name, name)) || sameName(name, HUB_MCP_NAME)) {
      name = `${base}-copy-${i++}`;
    }
  }
  return {
    ...EMPTY_DRAFT,
    name,
    enabled: incoming.enabled,
    transport: incoming.transport,
    command: incoming.command ?? '',
    url: incoming.url ?? '',
    secrets: incoming.keys.map((key) => ({ key, value: '', kept: false })),
  };
}

export function unreviewedEndpoint(draft: ConnectorDraft, installed: Connector[], reviewed: string[]) {
  const endpoint = draft.transport === 'stdio' ? undefined : connectorEndpoint(draft.url);
  return (
    !!endpoint && installed.some((c) => connectorEndpoint(c.url) === endpoint && !reviewed.includes(c.name))
  );
}
