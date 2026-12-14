import { HUB_MCP_NAME } from '@aieditor/shared';
import type { HubLaunch, McpServerLaunch } from '../backend.ts';

const pairs = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));

/**
 * The `mcpServers` of ACP `session/new` and `session/load`: the hub and the user's connectors. Every agent
 * runs stdio servers; HTTP and SSE ones only when it says so in `mcpCapabilities`, so the rest are `skipped`.
 */
export function acpMcpServers(
  hub: HubLaunch | null,
  connectors: McpServerLaunch[] = [],
  caps: { http?: boolean; sse?: boolean } = {},
): { servers: Array<Record<string, unknown>>; skipped: McpServerLaunch[] } {
  const servers: Array<Record<string, unknown>> = [];
  const skipped: McpServerLaunch[] = [];
  if (hub) servers.push({ name: HUB_MCP_NAME, command: hub.command, args: hub.args, env: pairs(hub.env) });
  for (const s of connectors) {
    if (s.name === HUB_MCP_NAME) continue;
    if (s.transport === 'stdio')
      servers.push({ name: s.name, command: s.command, args: s.args, env: pairs(s.env) });
    else if (caps[s.transport])
      servers.push({ type: s.transport, name: s.name, url: s.url, headers: pairs(s.headers) });
    else skipped.push(s);
  }
  return { servers, skipped };
}
