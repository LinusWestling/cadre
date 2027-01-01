import type { AgentToolsInfo } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { HarnessCapabilities } from './HarnessCapabilities.tsx';

let data: AgentToolsInfo | undefined;
vi.mock('../../../state/app.tsx', () => ({ useApp: () => ({}) }));
vi.mock('../../connectors/data.ts', () => ({ useConnectorChecks: () => ({ checks: new Map() }) }));
vi.mock('./data.ts', () => ({ useAgentTools: () => ({ data }) }));

it('uses an inline loading status and shows the tool discovery note', () => {
  const render = () => renderToStaticMarkup(createElement(HarnessCapabilities, { backend: 'codex-acp' }));
  expect(render()).toMatch(/<span[^>]*role="status">Loading tools…<\/span>/);
  data = { backend: 'codex-acp', builtin: [], mcp: [], configFiles: [], note: 'Tool config not available.' };
  expect(render()).toContain(data.note);
  expect(render()).not.toContain('No servers');
});
