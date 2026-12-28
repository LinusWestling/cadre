import { expect, it, vi } from 'vitest';
import { testedRun } from './ci-tree.mjs';

const repo = 'org/repo';
const head = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const direct = `tree ${tree}\nparent ${'c'.repeat(40)}\n`;
const merge = `${direct}parent ${head}\n\nMerge`;

function actions({ owner = repo, source = tree, job = 'success', step = 'success' } = {}) {
  return vi
    .fn()
    .mockReturnValueOnce({
      workflow_runs: [{ id: 12, head_sha: head, head_repository: { full_name: owner } }],
    })
    .mockReturnValueOnce({
      jobs: [{ name: 'check', conclusion: job, steps: [{ name: `Test tree ${source}`, conclusion: step }] }],
    });
}

it('reuses a successful check of the actual merge tree even if another runner is still queued', () => {
  const api = actions();
  expect(testedRun(merge, repo, api)).toBe(12);
  expect(api).toHaveBeenCalledWith(`workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`);
  expect(api).toHaveBeenCalledWith('runs/12/jobs');
});

it('always tests direct pushes, including a commit message resembling parent headers', () => {
  const api = actions();
  expect(testedRun(`${direct}\nparent ${head}`, repo, api)).toBeUndefined();
  expect(api).not.toHaveBeenCalled();
});

it('runs the suite for changed trees, forks, missing, unfinished, failed and skipped checks', () => {
  for (const api of [
    actions({ source: head }),
    actions({ owner: 'fork/repo' }),
    () => ({ workflow_runs: [] }),
    actions({ job: 'in_progress' }),
    actions({ job: 'failure' }),
    actions({ step: 'skipped' }),
  ])
    expect(testedRun(merge, repo, api)).toBeUndefined();
});
