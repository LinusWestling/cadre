import { APP_NAME, type RepoInfo } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { ChoiceRow } from '../../design/controls.tsx';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { Icon } from '../../design/Icon.tsx';
import { SetupPanel } from '../../design/SetupPanel.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { useProjectChoices } from '../../domains/onboarding/data.ts';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';
import { SetupAssembly } from './SetupAssembly.tsx';

export function ProjectStep({
  path,
  paused = false,
  onSelect,
  onBack,
  onNext,
}: {
  path: string | null;
  paused?: boolean;
  onSelect: (path: string | null) => void;
  onBack: () => void;
  onNext: (repo: RepoInfo) => void;
}) {
  const { repo, repos, conn } = useApp();
  const project = useProjectChoices(true, path);
  const [typed, setTyped] = useState('');
  const [showPath, setShowPath] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickerFeedback, setPickerFeedback] = useState('');
  const [opened, setOpened] = useState<RepoInfo>();
  const [slow, setSlow] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const next = useRef(onNext);
  next.current = onNext;
  useEffect(() => {
    if (!opened || paused || conn !== 'open') return;
    const timer = setTimeout(() => next.current(opened), reduced ? 0 : 500);
    return () => clearTimeout(timer);
  }, [opened, paused, reduced, conn]);
  useEffect(() => {
    if (showPath) input.current?.focus();
  }, [showPath]);
  useEffect(() => {
    if (!project.opening) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [project.opening]);

  const { discovered, selected, opening } = project;
  const found = discovered.data ?? [];
  const recent = repos.filter((r) => !r.hidden);
  const candidate = path === repo?.path ? repo : selected.data;
  const foundRow = found.find((item) => item.path === path);
  const name = candidate?.name ?? path?.split(/[\\/]/).filter(Boolean).at(-1) ?? 'project';
  const unavailable = picking || opening || conn !== 'open';

  const select = (value: string | null) => {
    project.clear();
    setPickerFeedback('');
    onSelect(value);
  };

  const browse = async () => {
    if (!desktop?.pickFolder) {
      setShowPath(true);
      input.current?.focus();
      return;
    }
    setPicking(true);
    setPickerFeedback('');
    try {
      const picked = await desktop.pickFolder();
      if (picked) select(picked);
      else setPickerFeedback('Folder picker canceled. Choose a project whenever you’re ready.');
    } catch {
      setPickerFeedback('The folder picker could not open. Enter the folder path below.');
      setShowPath(true);
    } finally {
      setPicking(false);
    }
  };

  if (opened) {
    return (
      <SetupPanel
        step="agent"
        title={`${opened.name} is open`}
        description={`${APP_NAME} will check for coding agents and their existing sign-ins next.`}
        footer={
          <>
            <button type="button" className="btn ghost lg" onClick={() => setOpened(undefined)}>
              Back
            </button>
            <span className="sp" />
            <button
              type="button"
              className="btn pri lg"
              data-testid="ob-continue"
              onClick={() => onNext(opened)}
            >
              Check agents now <Icon name="right" />
            </button>
          </>
        }
      >
        <SetupAssembly stage="project" />
        <StatusNote tone="ok" title={opened.kind === 'folder' ? 'Folder ready' : 'Project ready'}>
          {opened.path}
        </StatusNote>
      </SetupPanel>
    );
  }

  return (
    <SetupPanel
      step="project"
      title={opening ? `Opening ${name}…` : path ? `Open ${name}?` : 'Choose a project'}
      description={
        path ? (
          <code className="setup-path">{path}</code>
        ) : (
          'Open a repository or folder on this computer. You’ll choose where the agent works before sending a task.'
        )
      }
      footer={
        <>
          <button
            type="button"
            className="btn ghost lg"
            disabled={unavailable}
            onClick={() => (path ? select(null) : onBack())}
          >
            Back
          </button>
          <span className="sp" />
          {path && (
            <button
              type="button"
              className="btn pri lg"
              disabled={unavailable || !candidate}
              onClick={() => void project.open(path).then((value) => value && setOpened(value))}
              data-testid="ob-continue"
            >
              {opening
                ? 'Opening…'
                : path === repo?.path
                  ? 'Continue with this project'
                  : candidate?.kind === 'folder'
                    ? 'Open folder'
                    : 'Open project'}
            </button>
          )}
        </>
      }
    >
      {path ? (
        <>
          {opening ? (
            <StatusNote
              tone="busy"
              title={slow ? 'Opening is taking longer than usual' : 'Checking the folder'}
            >
              {APP_NAME} is checking and remembering the selected project.
            </StatusNote>
          ) : project.error || selected.error ? (
            <StatusNote tone="error" title="Couldn’t open this folder">
              {project.error || selected.error?.message}
            </StatusNote>
          ) : candidate ? (
            <StatusNote
              title={
                candidate.kind === 'folder'
                  ? 'Agents work directly in this folder'
                  : 'Your first task uses this real checkout by default'
              }
            >
              {candidate.kind === 'folder'
                ? 'File tasks and chat are available. Git diffs, branches and separate worktrees require a repository.'
                : `The agent works on ${candidate.head.branch ?? 'this checkout'} and can touch your existing files${foundRow?.dirty ? `, including ${foundRow.dirty} uncommitted changes` : ''}. You can choose a separate worktree before sending.`}
            </StatusNote>
          ) : (
            <StatusNote tone="busy" title="Checking the selected folder…" />
          )}
          {selected.error && (
            <div>
              <button type="button" className="btn" onClick={selected.reload}>
                Check folder again
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="row wrap gap-2">
            <button
              type="button"
              className="btn pri lg"
              disabled={unavailable}
              onClick={() => void browse()}
              data-testid="ob-choose"
            >
              <Icon name="folder" /> {picking ? 'Folder picker open…' : 'Browse folders'}
            </button>
            {desktop && !showPath && (
              <button type="button" className="btn ghost" onClick={() => setShowPath(true)}>
                Enter a path
              </button>
            )}
          </div>
          {picking && (
            <StatusNote tone="busy" title="The folder picker is open">
              Choose a folder there, or cancel to return here.
            </StatusNote>
          )}
          {pickerFeedback && <StatusNote title={pickerFeedback} />}
          {showPath && (
            <form
              className="stack gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (typed.trim()) select(typed.trim());
              }}
            >
              {!desktop && (
                <p className="t2 sm">
                  Paste a path here. The desktop app can also open the native folder picker.
                </p>
              )}
              <label className="stack gap-1">
                <span className="sm">Project path</span>
                <span className="in">
                  <Icon name="folder" size="s" />
                  <input
                    ref={input}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    placeholder="/path/to/project"
                    data-testid="ob-path"
                  />
                </span>
              </label>
              <div>
                <button type="submit" className="btn" disabled={!typed.trim() || unavailable}>
                  Check this path
                </button>
              </div>
            </form>
          )}
          {recent.length > 0 && <span className="cap">Recent</span>}
          {recent.map((item) => (
            <ChoiceRow
              key={item.path}
              on={false}
              onClick={() => select(item.path)}
              disabled={unavailable}
              label={item.name}
              description={<code className="setup-path">{item.path}</code>}
              trailing={<span className="chip">{item.kind === 'folder' ? 'Folder' : 'Repository'}</span>}
            />
          ))}
          {discovered.loading && <StatusNote tone="busy" title="Looking in common project folders…" />}
          {discovered.error && (
            <StatusNote tone="error" title={`${APP_NAME} couldn’t scan common folders`}>
              You can still browse or enter a path.{' '}
              <button type="button" className="btn sm" onClick={discovered.reload}>
                Retry scan
              </button>
            </StatusNote>
          )}
          {found.length > 0 && <span className="cap">Suggested projects</span>}
          {found
            .filter((item) => !recent.some((r) => r.path === item.path))
            .map((item) => (
              <ChoiceRow
                key={item.path}
                on={false}
                onClick={() => select(item.path)}
                disabled={unavailable}
                label={item.name}
                description={<code className="setup-path">{item.path}</code>}
                testId="ob-found"
                trailing={
                  <span className="chip">
                    <Icon name="branch" size="s" />
                    {item.branch ?? 'Git'} · {item.dirty ? `${item.dirty} changed` : 'clean'}
                  </span>
                }
              />
            ))}
          {!discovered.loading && !discovered.error && !found.length && (
            <p className="t3 sm">No projects found in common folders.</p>
          )}
        </>
      )}
    </SetupPanel>
  );
}
