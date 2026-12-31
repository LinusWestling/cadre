import { expect, it, vi } from 'vitest';
import { recentIssues } from '../src/modules/git/pullRequest.ts';

const repo = 'team/repo';
const issue = (number: number, createdAt = number, title = 'External ' + number) => ({
  number,
  title,
  url: `https://github.com/${repo}/issues/${number}`,
  createdAt: new Date(createdAt).toISOString(),
});
const page = (nodes: unknown[], hasNextPage = false, endCursor = 'next') =>
  JSON.stringify({
    data: { repository: { issues: { nodes, pageInfo: { hasNextPage, endCursor } } } },
  });
const read = (since: number, run: () => Promise<string>) =>
  recentIssues('.', repo, since, new AbortController().signal, run);

it('requests metadata only and paginates to the inclusive boundary', async () => {
  const run = vi.fn(async () => page([issue(1)], true)).mockResolvedValueOnce(page([issue(2)], true));
  expect(await read(2, run)).toEqual([{ number: 2, title: 'External 2' }]);
  expect(run).toHaveBeenCalledTimes(2);
  const args = JSON.stringify(run.mock.calls);
  expect(args).toContain('cursor=next');
  expect(args).toContain('states:[OPEN]');
  expect(args).not.toMatch(/body|comments|pullRequests/);
});

it.each([
  ['errors', '{"errors":[{}]}'],
  ['another repository', page([issue(2)]).replace('github.com/team', 'github.com/wrong')],
  ['no date', page([{ ...issue(2), createdAt: 'oops' }])],
  ['no title', page([issue(2, 2, '  ')])],
  ['a bad cursor', page([issue(2)], true, '')],
])('rejects a response with %s', async (_, raw) => {
  await expect(read(2, async () => raw)).rejects.toThrow();
});

it('makes hidden formatting in a title visible and clips an overlong one', async () => {
  const hidden = await read(0, async () => page([issue(1, 1, 'Check\u202e \u200bthis\nissue')]));
  expect(hidden[0]?.title).toBe('Check[U+202E] [U+200B]this issue');
  const long = await read(0, async () => page([issue(1, 1, '\u200B'.repeat(160))]));
  expect(long[0]?.title).toHaveLength(500);
});

it('stops a large backlog at the page budget', async () => {
  let n = 0;
  await expect(read(0, async () => page([issue(1)], true, String(++n)))).rejects.toThrow(
    'Too many new GitHub issues',
  );
  expect(n).toBe(20);
});
