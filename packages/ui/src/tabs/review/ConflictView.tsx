// biome-ignore-all lint/a11y/useSemanticElements: wireframe rows and checkboxes hold nested controls, so they are not native buttons/inputs
import type { GitStatus } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Pane } from '../../design/Pane.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useImportLookup } from '../../domains/git/data.ts';
import { baseName } from '../../domains/git/logic.ts';
import { type AskTarget, conflictPrompt } from '../../domains/sessions/askAi.ts';
import { useApp } from '../../state/app.tsx';
import { Col, ConflictNote, FileChoice } from './ConflictParts.tsx';
import {
  isTextConflict,
  type Loaded,
  parseConflicts,
  resolveBlock,
  shouldLoad,
  type Take,
  toLf,
  withFileEols,
} from './conflict.ts';
import { conflictMarks } from './conflictMarks.ts';
import { pushToast } from './gitToast.tsx';
import { DefinitionDialog, type DefinitionTarget, ReviewCode } from './ReviewDiff.tsx';
import { useNarrow } from './useDiffSet.ts';
import type { useGit } from './useGit.ts';

const theirsName = (status: GitStatus): string =>
  /Merge (?:remote-tracking )?branch '([^']+)'/.exec(status.operation?.message ?? '')?.[1] ?? 'theirs';

/** 3-way conflict resolver: ours · editable result · theirs, base on demand. Abort is always one click (cr-conflict). */
export function ConflictView({
  status,
  run,
  onAskAgent,
}: {
  status: GitStatus;
  run: ReturnType<typeof useGit>;
  onAskAgent: (title: string, prompt: (t: AskTarget) => string) => void;
}) {
  const { repo } = useApp();
  const [selPath, setSelPath] = useState<string | null>(null);
  const [result, setResult] = useState('');
  const [rev, setRev] = useState(0);
  const [cur, setCur] = useState(0);
  const [showBase, setShowBase] = useState(false);
  const [jump, setJump] = useState<number | null>(null);
  // One git action at a time: a second press while the first runs would only fail ("nothing to commit").
  const [act, busy] = useAction((fn: () => Promise<unknown>) => fn());
  const stacked = useNarrow(1100);
  const sig = `${status.counts.conflicted}:${status.entries.map((e) => `${e.path}${e.index}${e.worktree}`).join('|')}`;

  // The conflicted files, loaded again whenever the status changes (useRpc drops answers a newer load superseded).
  const conflicts = useRpc('git.conflicts', repo ? { repoId: repo.id } : null);
  const files = conflicts.error ? [] : conflicts.data;
  const { reload } = conflicts;
  const loadedSig = useRef(sig);
  useEffect(() => {
    if (loadedSig.current === sig) return;
    loadedSig.current = sig;
    reload();
  }, [sig, reload]);
  // A conflicted file edited outside the resolver (an agent, a terminal) stays "conflicted": no new status.
  const paths = files?.map((f) => f.path);
  useEvent('fs.changed', (e) => {
    if (e.repoId === repo?.id && paths?.some((p) => e.paths.includes(p))) reload();
  });

  const file = files?.find((f) => f.path === selPath);
  const baseLookup = useImportLookup(repo?.id ?? '', file?.path ?? '', undefined, 'conflict-base');
  const lookup = useImportLookup(repo?.id ?? '', file?.path ?? '');
  const [definition, openDefinition] = useState<DefinitionTarget>();
  useEffect(() => {
    if (!files) return;
    if (!files.some((f) => f.path === selPath)) setSelPath(files[0]?.path ?? null);
  }, [files, selPath]);
  // The result is loaded from the file once. This effect also runs when the list is read again and when the
  // tab is shown again (a kept tab re-runs its effects): `shouldLoad` keeps the choices made so far then.
  // The result is held in LF, like the editor's text; the file's own line endings come back when it is written
  // (`withFileEols`: line by line for a file that mixes LF and CRLF).
  const loaded = useRef<Loaded | null>(null);
  const load = (f: Loaded) => {
    loaded.current = { path: f.path, merged: f.merged };
    const text = toLf(f.merged);
    setResult(text);
    setRev((r) => r + 1);
    setCur(0);
    const first = parseConflicts(text)[0];
    setJump(first ? first.start + 1 : null);
  };
  const loadedPath = file?.path;
  const onDisk = file?.merged;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for another file or another text on disk, not for every edit of the result
  useEffect(() => {
    if (file && shouldLoad(loaded.current, file, result)) load(file);
  }, [loadedPath, onDisk]);

  const blocks = useMemo(() => parseConflicts(result), [result]);
  const idx = Math.min(cur, Math.max(0, blocks.length - 1));
  const block = blocks[idx];
  const original = toLf(file?.base ?? block?.base?.join('\n') ?? '');
  const snippet = block?.base?.join('\n');
  const offset = snippet ? original.indexOf(snippet) : -1;
  const baseLine = offset >= 0 ? original.slice(0, offset).split('\n').length : 1;
  const theirs = theirsName(status);
  const ours = status.branch.branch ?? 'HEAD';
  // The buttons inside the editor call the latest `take` (the editor keeps its extensions until it is rebuilt).
  const takeRef = useRef<(t: Take, at: number) => void>(() => {});
  const marks = useMemo(
    () => [conflictMarks({ ours, theirs }, (at, t) => takeRef.current(t, at))],
    [ours, theirs],
  );
  const clean = status.entries.filter(
    (e) =>
      e.index !== 'conflicted' &&
      e.index !== 'untracked' &&
      e.index !== 'unmodified' &&
      e.index !== 'ignored',
  );
  const isMerge = status.operation?.kind === 'merge';
  const total = files?.length ?? 0;

  const apply = (next: string) => {
    setResult(next);
    setRev((r) => r + 1);
  };
  const take = (t: Take, at = idx) => {
    if (!blocks[at]) return;
    const next = resolveBlock(result, at, t);
    setCur(next.index);
    setJump(next.line);
    apply(next.text);
  };
  takeRef.current = take;
  const go = (d: number) => {
    if (blocks.length === 0) return;
    const n = (idx + d + blocks.length) % blocks.length;
    setCur(n);
    setJump((blocks[n]?.start ?? 0) + 1);
  };
  /** Stage the file as resolved: with the edited text, with one side's file kept whole, or deleted. */
  const resolve = (how: { content: string } | { side: 'ours' | 'theirs' } | { remove: true }) =>
    act(async () => {
      if (!file) return;
      const r = await run('git.resolve', { path: file.path, content: '', ...how });
      if (r?.ok) pushToast({ ok: true, title: `Resolved ${baseName(file.path)}`, output: '' });
    });
  const ask = () =>
    onAskAgent(`Resolve conflicts with ${theirs}`, (t) =>
      conflictPrompt(
        { theirs, into: status.branch.branch ?? 'HEAD', files: files?.map((f) => f.path) ?? [] },
        t.prefix,
      ),
    );

  const nonText = file && !isTextConflict(file);

  return (
    <>
      <Pane as="aside" className="side cf-side" data-testid="conflict-sidebar">
        <div className="ph">
          <span className="cap ell">
            {isMerge ? `Merging ${theirs}` : `${status.operation?.kind ?? 'Conflicts'} in progress`}
          </span>
        </div>
        <div className="fill">
          <div className="scroll">
            <div className="list">
              <div className="grp">
                <span className="cap">
                  Conflicts · <RollingNumber value={total} />
                </span>
              </div>
              {files?.map((f) => (
                <div
                  key={f.path}
                  className={`frow${f.path === selPath ? ' on' : ''}`}
                  onClick={() => setSelPath(f.path)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelPath(f.path)}
                  role="button"
                  tabIndex={0}
                  title={f.path}
                  data-testid="conflict-row"
                >
                  <span className="dot err" />
                  <span className="nm">{baseName(f.path)}</span>
                  <span className="t3 xs">
                    {!isTextConflict(f)
                      ? ''
                      : f.path === selPath
                        ? blocks.length
                          ? `${idx + 1} of ${blocks.length}`
                          : '✓'
                        : `${parseConflicts(f.merged).length}`}
                  </span>
                </div>
              ))}
              <div className="grp">
                <span className="cap">
                  Merged cleanly · <RollingNumber value={clean.length} />
                </span>
              </div>
              {clean.map((e) => (
                <div key={e.path} className="frow" title={e.path}>
                  <span className="gst A">✓</span>
                  <span className="nm mono xs">{baseName(e.path)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="row cf-foot">
          {isMerge && (
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy}
              onClick={() => void act(() => run('git.merge.abort'))}
              data-testid="abort-merge"
            >
              Abort merge
            </button>
          )}
          <span className="sp" />
          <button
            type="button"
            data-testid="complete-merge"
            className={`btn sm pri${total === 0 && isMerge && !busy ? '' : ' dis'}`}
            disabled={!(total === 0 && isMerge) || busy}
            title={
              isMerge
                ? total
                  ? 'Resolve every conflict first'
                  : 'Create the merge commit'
                : 'Finish this in a terminal'
            }
            onClick={() =>
              void act(() => run('git.commit', { message: status.operation?.message ?? `Merge ${theirs}` }))
            }
          >
            Complete merge
          </button>
        </div>
      </Pane>
      <Pane className="grow" data-testid="conflict-view">
        {!file ? (
          <ConflictNote icon="check" title={files ? 'All conflicts are resolved' : 'Loading…'}>
            {files && 'Complete the merge from the left, or abort it.'}
          </ConflictNote>
        ) : (
          <>
            <div className="ph">
              <span className="mono b ell">{file.path}</span>
              {!nonText && (
                <>
                  <span className="t3 xs">
                    {blocks.length ? `conflict ${idx + 1} of ${blocks.length}` : 'no conflicts left'}
                  </span>
                  <IconButton
                    icon="cl"
                    label="Previous conflict"
                    size="s"
                    ghost
                    onClick={() => go(-1)}
                    data-testid="prev-conflict"
                  />
                  <IconButton
                    icon="cr"
                    label="Next conflict"
                    size="s"
                    ghost
                    onClick={() => go(1)}
                    data-testid="next-conflict"
                  />
                </>
              )}
              <span className="sp" />
              {!nonText && (
                <button
                  type="button"
                  className={`btn sm ghost${showBase ? ' on' : ''}`}
                  onClick={() => setShowBase(!showBase)}
                  data-testid="show-base"
                >
                  {showBase ? 'Hide original' : 'Show original'}
                </button>
              )}
              <button type="button" className="btn sm ghost" onClick={ask}>
                <Icon name="agent" size="s" />
                Ask an agent
              </button>
              {!nonText && (
                <button
                  type="button"
                  data-testid="mark-resolved"
                  className={`btn sm pri${blocks.length === 0 && !busy ? '' : ' dis'}`}
                  disabled={blocks.length > 0 || busy}
                  title={blocks.length ? 'Resolve every conflict in this file first' : 'Stage the result'}
                  onClick={() => void resolve({ content: withFileEols(result, file.merged) })}
                >
                  <Icon name="check" size="s" />
                  Mark resolved
                </button>
              )}
            </div>
            {nonText ? (
              <FileChoice
                file={file}
                busy={busy}
                onKeep={(side) => void resolve({ side })}
                onDelete={() => void resolve({ remove: true })}
              />
            ) : (
              <>
                <div className="cf-bar" data-testid="conflict-bar">
                  {block ? (
                    <>
                      <span className="t2 sm">
                        Each conflict shows <b className="cf-key ours">your version</b> and the{' '}
                        <b className="cf-key theirs">incoming version</b>. Keep one or both, or edit the text.
                      </span>
                      <span className="sp" />
                      <button
                        type="button"
                        className="cf-keep ours"
                        onClick={() => take('ours')}
                        data-testid="take-ours"
                        title={`Use the lines from ${ours} for conflict ${idx + 1}`}
                      >
                        Keep yours
                      </button>
                      <button
                        type="button"
                        className="cf-keep theirs"
                        onClick={() => take('theirs')}
                        data-testid="take-theirs"
                        title={`Use the lines from ${theirs} for conflict ${idx + 1}`}
                      >
                        Keep incoming
                      </button>
                      <button
                        type="button"
                        className="cf-keep both"
                        onClick={() => take('both')}
                        data-testid="take-both"
                        title="Use both, yours first"
                      >
                        Keep both
                      </button>
                    </>
                  ) : (
                    <>
                      <Icon name="check" size="s" />
                      <span className="sm">
                        Every conflict in this file is settled. Mark it resolved to stage it.
                      </span>
                      <span className="sp" />
                    </>
                  )}
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() => load(file)}
                    title="Bring back every conflict in this file"
                    data-testid="reset-conflicts"
                  >
                    Start over
                  </button>
                </div>
                <div
                  className="cf-grid"
                  style={{
                    gridTemplateColumns: showBase && !stacked ? 'minmax(0, 1fr) minmax(0, 2fr)' : '1fr',
                    // Narrow windows: the original sits above the result.
                    gridTemplateRows: showBase && stacked ? 'minmax(100px, 30%) minmax(0, 1fr)' : undefined,
                  }}
                >
                  {showBase && (
                    <Col title={<b className="sm">Before either change</b>}>
                      <div className="fill" data-testid="snippet">
                        <ReviewCode
                          version="conflict-base"
                          path={file.path}
                          value={original}
                          docKey={`${file.path}:base:${rev}`}
                          scrollToLine={baseLine}
                          readOnly
                          lookup={baseLookup}
                          onImport={(to) => openDefinition({ ...to, version: 'conflict-base' })}
                        />
                      </div>
                    </Col>
                  )}
                  <div className="cf-col cf-result">
                    <ReviewCode
                      version="worktree"
                      lookup={lookup}
                      onImport={(to) => openDefinition({ ...to, version: 'worktree' })}
                      docKey={`${file.path}:${rev}`}
                      value={result}
                      path={file.path}
                      scrollToLine={jump}
                      extensions={marks}
                      onChange={setResult}
                    />
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </Pane>
      {definition && <DefinitionDialog target={definition} onClose={() => openDefinition(undefined)} />}
    </>
  );
}
