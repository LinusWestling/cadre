import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DevServerPane } from './DevServerPane.tsx';

vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ repo: { id: 'repo' } }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ conn: 'open' }) }));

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
