import { GITHUB_POLL_MINUTES, githubRepo } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { SettingsGroup } from '../../design/layout.tsx';
import { useIssueSource, useIssues } from '../../domains/git/data.ts';
import { IssueSubscriptions } from '../../domains/plan/IssueSubscriptions.tsx';
import { pollFrequency } from '../../domains/plan/logic.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';

export function AutomationsSettings() {
  return (
    <>
      <SettingsGroup title="GitHub issues">
        <Schedule />
        <div className="settings-block stack gap-2">
          <b>How to connect</b>
          <div>
            1. Install the{' '}
            <a href="https://cli.github.com/" target="_blank" rel="noreferrer">
              GitHub CLI
            </a>{' '}
            on this computer.
          </div>
          <div>
            2. In a terminal, run <code>gh auth login --hostname github.com --web</code> and sign in.
          </div>
          <div>
            3. Check access below, then select <b>Enable imports</b>.
          </div>
        </div>
      </SettingsGroup>
      <SettingsGroup title="Repositories">
        <ConnectRepository />
      </SettingsGroup>
    </>
  );
}
function Schedule() {
  const { settings, patch } = useSettings();
  const [draft, edit] = useState<string>();
  const [save, saving] = useAction(async (minutes: number) => {
    if (await patch({ githubPollMinutes: minutes })) edit(undefined);
  });
  if (!settings)
    return (
      <div className="settings-block" role="status">
        Loading schedule…
      </div>
    );
  const current = settings.githubPollMinutes;
  const { min, max } = GITHUB_POLL_MINUTES;
  const minutes = Number(draft ?? current);
  const valid = Number.isInteger(minutes) && minutes >= min && minutes <= max;
  return (
    <form
      className="settings-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && current !== minutes && !saving) void save(minutes);
      }}
    >
      <div className="stack grow gap-1">
        <b>Check for new issues</b>
        <span className="t3 xs" role="status">
          {valid
            ? 'Checks all enabled repositories ' + pollFrequency(current) + ' while the desktop app runs.'
            : 'Enter a whole number from ' + min + ' to ' + max + '.'}
        </span>
      </div>
      <div className="row wrap gap-2">
        <label className="row gap-2">
          <input
            className="in settings-limit"
            aria-label="Polling interval in minutes"
            type="number"
            step={1}
            required
            min={min}
            max={max}
            value={draft ?? current}
            disabled={saving}
            onChange={(event) => edit(event.currentTarget.value)}
          />
          minutes
        </label>
        <button className="btn" type="submit" disabled={saving || !valid || current === minutes}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}
function ConnectRepository() {
  const { repo } = useApp();
  const source = useIssueSource(repo?.kind === 'repo' ? repo.id : undefined);
  const [input, edit] = useState<string>();
  const [checked, check] = useState<string>();
  const raw = input ?? source.data ?? '';
  const github = raw.trim().toLowerCase();
  const valid = githubRepo.safeParse(github).success;
  const active = !!checked && checked === github;
  const { loading, error, data, reload } = useIssues(active ? { github, query: '', limit: 1 } : null);
  const verified = active && !loading && !error && data;
  return (
    <>
      <form
        className="settings-block stack gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) {
            if (active) reload();
            else check(github);
          }
        }}
      >
        <div className="row wrap gap-2">
          <input
            className="in grow"
            aria-label="GitHub repository"
            placeholder="owner/repository"
            value={raw}
            maxLength={200}
            onChange={(e) => {
              check(undefined);
              edit(e.currentTarget.value);
            }}
          />
          <button className="btn" type="submit" disabled={!valid || (active && loading)}>
            {active && loading ? 'Checking…' : 'Check access'}
          </button>
        </div>
        {active && error ? (
          <div role="alert">
            Couldn’t read issues. Check the repository name and run{' '}
            <code>gh auth status --hostname github.com</code> to verify access.
          </div>
        ) : verified ? (
          <div role="status">Access confirmed for {github}.</div>
        ) : raw && !valid ? (
          <div className="t3 xs">Use owner/repository, without the GitHub URL.</div>
        ) : null}
        <div className="t3 xs">
          New open issues appear in global To-do. Import older issues manually from Plan.
        </div>
      </form>
      <IssueSubscriptions github={verified ? github : undefined} settings />
    </>
  );
}
