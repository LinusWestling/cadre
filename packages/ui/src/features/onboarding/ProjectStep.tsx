import { type CSSProperties, useEffect, useId, useRef, useState } from 'react';
import { ChoiceRow } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Pane } from '../../design/Pane.tsx';
import { useProjectChoices } from '../../domains/onboarding/data.ts';
import { duplicateProjectNames, projectBranchLabel } from '../../domains/onboarding/projects.ts';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';

import { SetupSteps } from './SetupSteps.tsx';

export function ProjectStep({
  active = true,
  single = false,
  initialPath,
  onNext,
}: {
  active?: boolean;
  single?: boolean;
  initialPath?: string | undefined;
  onNext: () => void;
}) {
  const { conn, repo, setRepo } = useApp();
  const project = useProjectChoices(active, initialPath);
  const [fallback, setFallback] = useState(!desktop?.pickFolder);
  const [typed, setTyped] = useState('');
  const [picking, setPicking] = useState(false);
  const [opened, setOpened] = useState<Awaited<ReturnType<typeof project.submit>>>();
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = useId();
  const next = useRef(onNext);
  next.current = onNext;
  const busy = picking || project.opening || conn !== 'open';
  const duplicates = duplicateProjectNames(project.rows);

  useEffect(() => {
    if (!active || conn !== 'open' || !opened) return;
    setOpened(undefined);
    setRepo(opened);
    next.current();
  }, [active, conn, opened, setRepo]);

  useEffect(() => {
    if (active && !single) heading.current?.focus({ preventScroll: true });
  }, [active, single]);

  async function open(paths: readonly string[]) {
    const result = await project.submit(paths);
    if (result) setOpened(result);
  }

  async function pick(path: string) {
    const selected = await project.addPath(path, single);
    if (single) await open([selected]);
  }

  async function browse() {
    if (!desktop?.pickFolder) {
      input.current?.focus();
      return;
    }
    setPicking(true);
    try {
      const path = await desktop.pickFolder();
      if (path) await pick(path);
    } catch {
      setFallback(true);
    } finally {
      setPicking(false);
    }
  }

  const panel = (
    <Pane className="setup-project" aria-labelledby={title}>
      <div className="setup-project-content">
        {!single && (
          <h1 id={title} className="xxl" tabIndex={-1} ref={heading} data-setup-focus>
            Project
          </h1>
        )}
        <div className="row gap-2">
          <button
            type="button"
            className="btn lg"
            disabled={busy}
            onClick={() => void browse()}
            data-testid="ob-choose"
          >
            <Icon name="folder" /> Browse
          </button>
        </div>
        {fallback && (
          <form
            className="row gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && typed.trim()) {
                setPicking(true);
                void pick(typed.trim()).finally(() => setPicking(false));
              }
            }}
          >
            <input
              ref={input}
              className="in grow"
              aria-label="Project path"
              placeholder="Project path"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              data-testid="ob-path"
            />
            <button type="submit" className="btn" disabled={busy || !typed.trim()}>
              Add
            </button>
          </form>
        )}
        <h2 className="cap" id={single ? title : undefined}>
          Suggested projects
        </h2>
        {project.discovered.loading && !project.rows.length && (
          <span role="status" className="t3 sm">
            Scanning…
          </span>
        )}
        {project.discovered.error && (
          <div className="row gap-2">
            <span className="warn-t sm" role="status">
              Couldn’t scan.
            </span>
            <button type="button" className="btn sm" onClick={project.discovered.reload}>
              Retry
            </button>
          </div>
        )}
        <fieldset className="setup-project-list" aria-label="Suggested projects">
          {project.rows.map((row, index) => {
            const branch = projectBranchLabel(row);
            const error = project.failures.get(row.path);
            const showPath = duplicates.has(row.name.toLowerCase());
            return (
              <div
                key={row.path}
                className="setup-project-row"
                style={{ '--i': Math.min(index, 6) } as CSSProperties}
              >
                <ChoiceRow
                  multi={!single}
                  on={project.picked.includes(row.path) || (single && repo?.path === row.path)}
                  label={row.name}
                  title={row.path}
                  description={
                    (showPath || error) && (
                      <>
                        {showPath && <code className="setup-project-path">{row.path}</code>}
                        {error && (
                          <span className="warn-t" role="alert">
                            {error}
                          </span>
                        )}
                      </>
                    )
                  }
                  trailing={
                    branch && (
                      <span className="chip">
                        <Icon name="branch" size="s" />
                        {branch}
                      </span>
                    )
                  }
                  disabled={busy}
                  onClick={() => (single ? void open([row.path]) : project.toggle(row.path))}
                  testId="ob-found"
                />
              </div>
            );
          })}
        </fieldset>
        {!single && (
          <footer className="setup-project-footer">
            <button
              type="button"
              className="btn pri lg"
              disabled={busy || !project.picked.length}
              onClick={() => void open(project.picked)}
              data-testid="ob-continue"
            >
              Next
            </button>
          </footer>
        )}
      </div>
    </Pane>
  );
  return single ? (
    panel
  ) : (
    <div className="setup-step">
      <SetupSteps step={1} />
      {panel}
    </div>
  );
}
