import { REPO_CONFIG_DIR } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DevServerPane } from './DevServerPane.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ repo: { id: 'repo' } }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ conn: 'open' }) }));
/** Set: the daemon could not read run.json. */
const runJson = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('../../api/hooks.ts', async (original) => {
  const real = await original<typeof import('../../api/hooks.ts')>();
  return {
    ...real,
    useRpc: function useRpc(...args: Parameters<typeof real.useRpc>) {
      const answer = real.useRpc(...args);
      return args[0] === 'devserver.configs' && runJson.error
        ? { ...answer, error: runJson.error, loading: false }
        : answer;
    },
  };
});

it('reserves no log area for an externally started Metro process or an empty workspace', () => {
  const server = {
    repoId: 'repo',
    configId: 'detected:8081',
    status: 'running' as const,
    detected: { port: 8081, pid: 12, command: 'expo start', cwd: '/app' },
  };
  for (const data of [[server], []]) {
    const html = renderToStaticMarkup(
      createElement(DevServerPane, {
        states: { data, loading: false, error: undefined, reload: () => {} },
      }),
    );
    expect(html).not.toContain('pv-dev-logs');
    expect(html).toContain('Tablet width');
    expect(html).toContain('Phone width');
    expect(html).toContain('Desktop width');
    if (data.length) expect(html).toContain('dev-detected');
  }
});

it('offers no config editor until run.json has been read, so Save cannot replace it with an empty list', () => {
  // A broken run.json (a trailing comma) is an error from the daemon; saving from an empty editor
  // would overwrite the file and every configuration in it.
  runJson.error = new Error(`${REPO_CONFIG_DIR}/run.json is not valid JSON`);
  const html = renderToStaticMarkup(
    createElement(DevServerPane, {
      states: { data: [], loading: false, error: undefined, reload: () => {} },
    }),
  );
  expect(html).toContain('not valid JSON');
  const buttons = html.split('</button>');
  for (const name of ['dev-config-open', 'Add configuration'])
    expect(buttons.find((b) => b.includes(name))?.slice(-400)).toMatch(/<button[^>]*disabled=""/);
});
