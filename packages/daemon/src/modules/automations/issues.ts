import { clippedIssueText } from '@aieditor/shared';
import type { GitHubIssue } from '../git/index.ts';

export type GitHubReader = (
  dir: string,
  repo: string,
  since: number,
  signal: AbortSignal,
) => Promise<GitHubIssue[]>;

function batch(lines: string[]) {
  const limit = 24000;
  let size = 0;
  for (const [i, line] of lines.entries()) {
    size += line.length + 1;
    if (size > limit)
      return {
        count: lines.length,
        context: lines.slice(0, i).join('\n') + '\n[Showing ' + i + ' of ' + lines.length + ']',
      };
  }
  return { count: lines.length, context: lines.join('\n') || 'No open issues.' };
}

export async function githubIssues(read: GitHubReader, dir: string, repo: string, signal: AbortSignal) {
  const issues = await read(dir, repo, 0, signal);
  return batch(issues.map((i) => '#' + i.number + ' · ' + i.title));
}

/** Only the fixed API host receives credentials. Never follow a server-supplied link with a token. */
export async function sentryIssues(project: string, token: string, signal: AbortSignal) {
  const url = new URL('https://sentry.io/api/0/projects/' + project + '/issues/');
  url.searchParams.set('query', 'is:unresolved');
  const lines: string[] = [];
  const cursors = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const response = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { error: 'Sentry returned HTTP ' + response.status + '. Check access and project.' };
    }
    const data: unknown = await response.json();
    if (!Array.isArray(data)) throw new Error('Invalid issues response');
    for (const item of data) {
      if (typeof item.shortId !== 'string' || typeof item.title !== 'string')
        throw new Error('Missing issue fields');
      const title = clippedIssueText(item.title, 320);
      const users = typeof item.userCount === 'number' ? ' · ' + item.userCount + ' users' : '';
      lines.push(clippedIssueText(item.shortId, 64) + ' · ' + title + users);
    }
    const link = response.headers
      .get('link')
      ?.split(',')
      .find((l) => l.includes('rel="next"'));
    if (!link || link.includes('results="false"')) return batch(lines);
    const cursor = link.match(/cursor="([^"]+)"/)?.[1];
    if (!cursor) throw new Error('Missing Sentry cursor');
    // A server that keeps pointing at a page already read would repeat it until the page limit.
    if (cursors.has(cursor))
      return { error: 'Sentry returned a repeated page link. The issue list is incomplete.' };
    cursors.add(cursor);
    url.searchParams.set('cursor', cursor);
  }
  return { error: 'More than 10 pages of Sentry issues. Choose a smaller project.' };
}
