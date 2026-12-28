import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The retry job uses the Ubuntu runner's Bash and jq. Keep local suites usable without them.
const shellTest = it.skipIf(!process.env.CI && spawnSync('bash', ['-c', 'command -v jq']).status !== 0);
const workflow = readFileSync(new URL('../.github/workflows/release-retry.yml', import.meta.url), 'utf8');
const script = workflow.split(/ {8}run: \|\r?\n/)[1]!;
const failedRelease = {
  path: '.github/workflows/release.yml',
  run_attempt: 1,
  status: 'completed',
  conclusion: 'failure',
};
const starved = { name: 'build (macos)', conclusion: 'cancelled', steps: [] };

// Exercise the workflow's shell with recorded job shapes. The shell functions handle every gh call and
// count sleeps instead of waiting. The release reads as in progress until `completesAt` slept seconds.
function retry(jobs: unknown[], run = failedRelease, completesAt = 0) {
  return execFileSync(
    'bash',
    [
      '-euo',
      'pipefail',
      '-c',
      `
    slept=0
    sleep() { slept=$((slept + $1)); }
    gh() {
      case "$*" in
        "api repos/org/repo/actions/runs/42")
          if ((slept >= COMPLETES_AT)); then echo "$RELEASE"; else echo "$IN_PROGRESS"; fi ;;
        "api repos/org/repo/actions/runs/42/attempts/1/jobs") echo "$JOBS" ;;
        "run rerun "*) echo "$*" ;;
        *) exit 2 ;;
      esac
    }
    ${script}`,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        REPO: 'org/repo',
        RUN: '42',
        ATTEMPT: '1',
        RELEASE: JSON.stringify(run),
        IN_PROGRESS: JSON.stringify({ ...run, status: 'in_progress', conclusion: null }),
        COMPLETES_AT: String(completesAt),
        JOBS: JSON.stringify({ jobs }),
      },
    },
  ).trim();
}

shellTest('retries only the failed jobs when a build never acquired a runner', () => {
  expect(
    retry([
      starved,
      { name: 'build (linux)', conclusion: 'success' },
      { name: 'publish release', conclusion: 'skipped' },
    ]),
  ).toBe('run rerun 42 --failed --repo org/repo');
});

shellTest('leaves completed steps, real failures, manual cancellations and stale dispatches alone', () => {
  expect(retry([])).toBe('');
  expect(retry([{ ...starved, steps: [{ conclusion: 'success' }] }])).toBe('');
  expect(retry([starved, { name: 'build (linux)', conclusion: 'failure' }])).toBe('');
  expect(retry([starved], { ...failedRelease, conclusion: 'cancelled' })).toBe('');
  expect(retry([starved], { ...failedRelease, run_attempt: 2 })).toBe('');
  expect(retry([starved], { ...failedRelease, path: '.github/workflows/ci.yml' })).toBe('');
});

shellTest('retries a release that completes during the final wait', () => {
  expect(retry([starved], failedRelease, 20)).toBe('run rerun 42 --failed --repo org/repo');
});

shellTest('fails visibly when the release never completes', () => {
  expect(() => retry([starved], failedRelease, 1000)).toThrow(
    expect.objectContaining({ status: 1, stdout: expect.stringContaining('::error::') }),
  );
});
