// A PR tests GitHub's temporary merge checkout. Its head SHA alone cannot prove what ran.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function testedRun(commit, repo, api) {
  // Read only commit headers. The shallow checkout doesn't have the parents' objects.
  const headers = commit.split('\n\n', 1)[0];
  const parents = [...headers.matchAll(/^parent ([a-f0-9]{40})$/gm)];
  if (parents.length !== 2) return;
  const tree = /^tree ([a-f0-9]{40})$/m.exec(headers)?.[1];
  if (!tree) return;
  const head = parents[1][1];
  const { workflow_runs: runs } = api(`workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`);
  const run = runs[0];
  if (!run || run.head_repository?.full_name !== repo || run.head_sha !== head) return;
  const { jobs } = api(`runs/${run.id}/jobs`);
  const check = jobs.find((job) => job.name === 'check');
  if (check?.conclusion !== 'success') return;
  if (check.steps.some((step) => step.name === `Test tree ${tree}` && step.conclusion === 'success'))
    return run.id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  try {
    const commit = execFileSync('git', ['cat-file', 'commit', 'HEAD'], { encoding: 'utf8' });
    const run = testedRun(commit, repo, (path) =>
      JSON.parse(
        execFileSync('gh', ['api', `repos/${repo}/actions/${path}`], { encoding: 'utf8', timeout: 5000 }),
      ),
    );
    if (run) console.log(`tested=${run}`);
  } catch {
    // Missing Actions access, an API outage or an unfamiliar response must leave the suite enabled.
    console.error('Could not verify a matching PR test run. Running the suite here.');
  }
}
