import type { DiffHunk, DiffLine, GitDiffFile } from '@aieditor/shared';
import { Fragment, type ReactNode, useMemo, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { DiffCall } from './DiffCall.tsx';
import type { useImportLookup } from './data.ts';
import { highlight } from './highlight.tsx';
import type { Destination } from './importDefinition.ts';
import { useLanguage } from './languages.ts';
import { markWords } from './markWords.tsx';
import { diffDefinition, useDiffParser } from './navigation.ts';
import { diffSyntax } from './staticSyntax.tsx';
import { hunkRange, type Ranges, wordMarks } from './wordDiff.ts';

export type DiffLayout = 'split' | 'uni';
/** Which hunk actions to offer: unstaged (stage / discard), staged (unstage) or none (read-only). */
export type HunkMode = 'unstaged' | 'staged' | 'none';

const MAX_LINES = 4000;

function hunkTitle(h: DiffHunk): string {
  const ctx = /^@@ [^@]+@@ ?(.*)$/.exec(h.header)?.[1] ?? '';
  return `@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${ctx}`.trim();
}

const mark = (k: DiffLine['kind']) => (k === 'add' ? '+' : k === 'del' ? '−' : '');

function Ln({
  l,
  no,
  cls,
  syntax,
  marks,
}: {
  marks?: Ranges | undefined;
  syntax?: ReactNode;
  l: DiffLine | null;
  no?: number | undefined;
  cls?: string;
}) {
  if (!l) {
    return (
      <div className="ln nil">
        <i />
        <s />
        <span>{' '}</span>
      </div>
    );
  }
  return (
    <div className={`ln ${cls ?? (l.kind === 'context' ? '' : l.kind)}`}>
      <i>{no ?? ''}</i>
      <s>{mark(l.kind)}</s>
      <span title={l.text.length > 90 ? l.text : undefined}>
        {l.kind === 'meta' ? (
          <em className="diff-meta">{l.text}</em>
        ) : marks ? (
          markWords(syntax ?? highlight(l.text), marks)
        ) : (
          (syntax ?? highlight(l.text))
        )}
      </span>
    </div>
  );
}

/** Pair deletions with additions so split view lines up (blank "nil" rows fill the shorter side). */
export function pairLines(lines: DiffLine[]): Array<[DiffLine | null, DiffLine | null]> {
  const rows: Array<[DiffLine | null, DiffLine | null]> = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i] as DiffLine;
    if (l.kind === 'context') {
      rows.push([l, l]);
      i++;
    } else if (l.kind === 'meta') {
      i++;
    } else {
      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];
      while (i < lines.length && (lines[i] as DiffLine).kind === 'del') dels.push(lines[i++] as DiffLine);
      while (i < lines.length && (lines[i] as DiffLine).kind === 'add') adds.push(lines[i++] as DiffLine);
      if (dels.length === 0 && adds.length === 0) i++;
      for (let k = 0; k < Math.max(dels.length, adds.length); k++)
        rows.push([dels[k] ?? null, adds[k] ?? null]);
    }
  }
  return rows;
}

/** The hunks drawn before "show all": whole hunks until the line budget is used up. */
function shownHunks(file: GitDiffFile, all: boolean) {
  let budget = all ? Number.POSITIVE_INFINITY : MAX_LINES;
  let truncated = false;
  const shown: DiffHunk[] = [];
  for (const h of file.hunks) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    shown.push(h);
    budget -= h.lines.length;
  }
  return { shown, truncated };
}

export interface HunkHandlers {
  onStage?: (hunk: DiffHunk) => void;
  onUnstage?: (hunk: DiffHunk) => void;
  onDiscard?: (hunk: DiffHunk) => void;
}

function HunkBar({
  h,
  mode,
  on,
  review,
  loading,
}: {
  h: DiffHunk;
  mode: HunkMode;
  on: HunkHandlers;
  review: boolean;
  loading: boolean;
}) {
  const range = review ? hunkRange(h) : undefined;
  return (
    <div className="hunk" data-testid="hunk-bar" title={range && (h.header || hunkTitle(h))}>
      <span className="ell">
        {range ? (
          <>
            <b>{range.where}</b> {range.context}
          </>
        ) : (
          hunkTitle(h)
        )}
      </span>
      <span className="sp" />
      {loading && (
        <span className="t3 xs" role="status">
          Loading definitions…
        </span>
      )}
      {mode === 'staged' && (
        <>
          <span className="chip ac diff-chip">
            <Icon name="check" size="s" />
            staged
          </span>
          <button type="button" className="btn sm" data-hunk-primary onClick={() => on.onUnstage?.(h)}>
            Unstage hunk
          </button>
        </>
      )}
      {mode === 'unstaged' && (
        <>
          <button type="button" className="btn sm ghost danger" onClick={() => on.onDiscard?.(h)}>
            Discard…
          </button>
          <button type="button" className="btn sm" data-hunk-primary onClick={() => on.onStage?.(h)}>
            Stage hunk
          </button>
        </>
      )}
    </div>
  );
}

export interface DiffNavigation {
  path: string;
  source: string;
  lookup: ReturnType<typeof useImportLookup>;
  open: (to: Destination) => void;
}

export function DiffView({
  before,
  after,
  file,
  layout,
  mode,
  handlers,
  leftLabel = 'base',
  rightLabel = 'working tree',
  wrap = false,
  review = false,
  loadingDefinitions = false,
}: {
  before?: DiffNavigation | undefined;
  after?: DiffNavigation | undefined;
  file: GitDiffFile;
  layout: DiffLayout;
  mode: HunkMode;
  handlers: HunkHandlers;
  leftLabel?: string;
  rightLabel?: string;
  wrap?: boolean;
  /** The review tab's reading aids: changed words marked, hunk ranges in plain English. */
  review?: boolean;
  loadingDefinitions?: boolean;
}) {
  const [all, setAll] = useState(false);
  const { support: language, loading: loadingLanguage } = useLanguage(
    !file.binary && file.hunks.length ? file.path : '',
  );
  const { support: previousLanguage, loading: loadingPrevious } = useLanguage(
    file.oldPath && !file.binary ? file.oldPath : '',
  );
  const oldGrammar = loadingPrevious ? undefined : (previousLanguage ?? language);
  const waitingForGrammar =
    (!!after && loadingLanguage) || (!!before && (loadingPrevious || (!previousLanguage && loadingLanguage)));
  const { state: old, loading: parsingOld } = useDiffParser(before?.source, oldGrammar);
  const { state: current, loading: parsingNew } = useDiffParser(after?.source, language);
  const syntax = useMemo(() => {
    const grammar = language ?? previousLanguage;
    if (!grammar) return;
    return diffSyntax(
      file,
      grammar,
      (line, col, text, side) => {
        const state = side === 'old' ? old : current;
        const nav = side === 'old' ? before : after;
        const number = side === 'old' ? line.oldNo : line.newNo;
        if (!nav || !number || !state) return;
        const target = diffDefinition(state, number, line.text, col);
        if (target)
          return (
            <DiffCall
              key={`${side}-${col}`}
              path={nav.path}
              lookup={nav.lookup}
              target={target}
              text={text}
              name={state.sliceDoc(target.from, target.to)}
              open={nav.open}
            />
          );
      },
      previousLanguage,
      { old, new: current },
    );
  }, [file, language, previousLanguage, before, after, old, current]);
  const { shown, truncated } = useMemo(() => shownHunks(file, all), [file, all]);
  const marks = useMemo(() => (review ? wordMarks(shown, pairLines) : undefined), [review, shown]);
  if (file.binary) {
    return (
      <Empty testId="diff-binary">
        Binary file {file.status === 'untracked' ? 'not tracked yet' : 'changed'}: no text diff.
      </Empty>
    );
  }
  if (file.hunks.length === 0) {
    return (
      <Empty testId="diff-empty">
        {file.status === 'renamed'
          ? `Renamed from ${file.oldPath ?? '?'}, no content changes.`
          : 'No textual changes.'}
      </Empty>
    );
  }
  return (
    <div
      data-testid="diff-view"
      data-layout={layout}
      data-review={review || undefined}
      className={wrap ? 'pdiff' : undefined}
    >
      {layout === 'split' && (
        <div className="split xs t3 diff-sides">
          <div>{leftLabel}</div>
          <div>{rightLabel}</div>
        </div>
      )}
      {shown.map((h) => (
        <div key={h.id}>
          <HunkBar
            loading={h === shown[0] && (loadingDefinitions || waitingForGrammar || parsingOld || parsingNew)}
            h={h}
            mode={file.status === 'untracked' ? 'none' : mode}
            on={handlers}
            review={review}
          />
          {layout === 'split' ? (
            <div className="split code rows">
              {pairLines(h.lines).map(([a, b], i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: stable row order
                <Fragment key={i}>
                  <Ln
                    syntax={a && syntax?.get(a, 'old')}
                    marks={a ? marks?.get(a) : undefined}
                    l={a}
                    no={a?.oldNo}
                  />
                  <Ln
                    syntax={b && syntax?.get(b, 'new')}
                    marks={b ? marks?.get(b) : undefined}
                    l={b}
                    no={b?.newNo}
                  />
                </Fragment>
              ))}
            </div>
          ) : (
            <div className="code">
              {h.lines.map((l, i) => (
                <Ln
                  syntax={syntax?.get(l)}
                  marks={marks?.get(l)}
                  // biome-ignore lint/suspicious/noArrayIndexKey: stable row order
                  key={i}
                  l={l}
                  no={l.kind === 'del' ? l.oldNo : (l.newNo ?? l.oldNo)}
                />
              ))}
            </div>
          )}
        </div>
      ))}
      {truncated && (
        <div className="row log-more">
          <button type="button" className="btn sm" onClick={() => setAll(true)}>
            Large diff: show all {file.hunks.reduce((n, h) => n + h.lines.length, 0)} lines
          </button>
        </div>
      )}
    </div>
  );
}
