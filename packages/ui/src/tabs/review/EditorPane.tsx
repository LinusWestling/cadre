import type { FileContent } from '@aieditor/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/client.ts';
import { latest } from '../../api/latest.ts';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import type { MenuItem } from '../../design/Popover.tsx';
import { CodeEditor, type CursorInfo, type EditorSelection } from '../../domains/git/CodeEditor.tsx';
import { cutText } from '../../domains/git/editorMenu.ts';
import { languageFor } from '../../domains/git/languages.ts';
import type { ImportTarget } from '../../domains/git/symbols.ts';
import { useAskAi } from '../../domains/sessions/components/AskAi.tsx';
import { useApp } from '../../state/app.tsx';
import { pushToast } from './gitToast.tsx';
import { type Destination, importDefinition } from './importDefinition.ts';

/** Unsaved edits survive switching files (kept per repo + path until saved or discarded). */
const drafts = new Map<string, string>();
export const hasDraft = (repoId: string, path: string): boolean => drafts.has(`${repoId}:${path}`);

/** Gutter marks for lines changed vs HEAD (cr-editor). Untracked files are all new. */
async function loadMarks(
  api: ReturnType<typeof useApp>['api'],
  repoId: string,
  path: string,
  lineCount: number,
): Promise<Map<number, 'add' | 'mod'>> {
  const marks = new Map<number, 'add' | 'mod'>();
  try {
    const status = await api.call('git.status', { repoId });
    const entry = status.entries.find((e) => e.path === path);
    if (entry?.index === 'untracked' || entry?.index === 'added') {
      for (let i = 1; i <= lineCount; i++) marks.set(i, 'add');
      return marks;
    }
    const files = await api.call('git.diff', { repoId, path, base: 'HEAD' });
    for (const h of files[0]?.hunks ?? []) {
      const hasDel = h.lines.some((l) => l.kind === 'del');
      for (const l of h.lines) if (l.kind === 'add' && l.newNo) marks.set(l.newNo, hasDel ? 'mod' : 'add');
    }
  } catch {
    // marks are decoration only
  }
  return marks;
}

/** The light editor: Edit view of the selected file with save (⌘S), find (⌘F) and an mtime conflict check. */
export function EditorPane({
  path,
  destination,
  onDefinition,
  onDirty,
  onSaved,
}: {
  path: string;
  destination?: Destination;
  onDefinition: (target: Destination) => void;
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
}) {
  const { api, repo, toast } = useApp();
  const repoId = repo?.id ?? '';
  const key = `${repoId}:${path}`;
  const [file, setFile] = useState<FileContent | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [text, setText] = useState('');
  const [rev, setRev] = useState(0);
  const [cursor, setCursor] = useState<CursorInfo>({ line: 1, col: 1 });
  const [marks, setMarks] = useState<Map<number, 'add' | 'mod'>>(new Map());
  const [stale, setStale] = useState(false);
  const current = useRef({ file, text });
  current.current = { file, text };
  // An older read (previous repo, or an fs.changed reload racing the first load) must never land last: `save`
  // would write its text to the current file.
  const [reads] = useState(latest);
  useEffect(() => () => reads.cancel(), [reads]);

  const load = useCallback(
    async (discardDraft: boolean) => {
      const live = reads.begin();
      try {
        const f = await api.call('fs.read', { repoId, path });
        if (!live()) return;
        if (discardDraft) drafts.delete(key);
        setFile(f);
        setError(undefined);
        const draft = drafts.get(key);
        setText(draft ?? f.content);
        setRev((r) => r + 1);
        setStale(false);
        onDirty(draft !== undefined && draft !== f.content);
        const m = await loadMarks(api, repoId, path, f.content.split('\n').length);
        if (live()) setMarks(m);
      } catch (e) {
        if (!live()) return;
        setFile(undefined);
        setError(
          e instanceof ApiError && e.code === 'not_found'
            ? 'This file no longer exists on disk.'
            : (e as Error).message,
        );
      }
    },
    [api, repoId, path, key, onDirty, reads],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only when the file changes
  useEffect(() => {
    void load(false);
  }, [repoId, path]);

  // Disk changes (agents, terminals) while the file is open: reload when clean, warn when edited.
  useEffect(() => {
    return api.on('fs.changed', (e) => {
      if (e.repoId !== repoId || !e.paths.includes(path)) return;
      const { file: f, text: tx } = current.current;
      if (!f || tx === f.content) void load(true);
      else setStale(true);
    });
  }, [api, repoId, path, load]);

  const dirty = file !== undefined && text !== file.content;
  // Marked text: right-click → Ask AI. The menu takes the place of the default one, so it keeps cut and paste.
  const ask = useAskAi({ path, version: dirty ? 'with unsaved changes in the editor' : undefined });
  const selectionMenu = (e: MouseEvent, s: EditorSelection) => {
    const replace = s.replace;
    const edit: MenuItem[] = replace
      ? [
          {
            label: 'Cut',
            divider: true,
            // Without a clipboard at all (an insecure page) the call itself throws: that keeps the text too.
            run: () =>
              void cutText(
                s.text,
                (text) => navigator.clipboard.writeText(text),
                () => replace(''),
              ).then(
                (cut) => cut || toast('Could not write to the clipboard: cut with the keyboard', 'error'),
              ),
          },
          {
            label: 'Paste',
            run: () =>
              void navigator.clipboard
                ?.readText()
                .then(replace, () => toast('Could not read the clipboard: paste with the keyboard', 'error')),
          },
        ]
      : [];
    if (s.goToDefinition) edit.unshift({ label: 'Go to Definition', run: s.goToDefinition });
    ask.open(e, { text: s.text, lines: { from: s.fromLine, to: s.toLine } }, edit);
  };
  async function followImport(target: ImportTarget, live: () => boolean) {
    try {
      const found = await importDefinition(
        path,
        target,
        async (candidate) => {
          const draft = drafts.get(`${repoId}:${candidate}`);
          if (draft !== undefined) return draft;
          try {
            const f = await api.call('fs.read', { repoId, path: candidate });
            return f.binary ? '' : f.content;
          } catch (error) {
            if (error instanceof ApiError && error.code === 'not_found') return;
            throw error;
          }
        },
        live,
      );
      if (!live()) return;
      if (found) onDefinition(found);
      else toast(`Couldn’t find ${target.name} in ${target.source}`, 'info');
    } catch {
      if (live()) toast(`Couldn’t open ${target.source}`, 'error');
    }
  }

  const save = useCallback(
    async (overwrite = false) => {
      const { file: f, text: tx } = current.current;
      if (!f || tx === f.content) return;
      try {
        const saved = await api.call('fs.write', {
          repoId,
          path,
          content: tx,
          ...(overwrite ? {} : { expectedMtimeMs: f.mtimeMs }),
        });
        drafts.delete(key);
        setFile(saved);
        setStale(false);
        onDirty(false);
        onSaved();
        setMarks(await loadMarks(api, repoId, path, tx.split('\n').length));
      } catch (e) {
        if (e instanceof ApiError && e.code === 'conflict') setStale(true);
        pushToast({
          ok: false,
          title:
            e instanceof ApiError && e.code === 'conflict'
              ? 'Not saved: the file changed on disk'
              : 'Could not save',
          output: (e as Error).message,
        });
      }
    },
    [api, repoId, path, key, onDirty, onSaved],
  );

  // ⌘S / Ctrl S saves from anywhere in the review tab (the editor itself also handles it when focused).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      void save();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [save]);

  const lang = useMemo(() => languageFor(path)?.name ?? 'Plain text', [path]);
  if (error) return <Empty>{error}</Empty>;
  if (!file) return <Empty>Loading…</Empty>;
  if (file.binary)
    return (
      <Empty>
        <span>This is a binary or very large file, so it can't be edited here.</span>
        <span className="xs">Use the Preview tab to look at it.</span>
      </Empty>
    );
  const eol = text.includes('\r\n') ? 'CRLF' : 'LF';
  return (
    <>
      {stale && (
        <div className="banner warn" data-testid="editor-stale">
          <Icon name="warn" size="s" />
          <span>This file changed on disk while you were editing.</span>
          <span className="sp" />
          <button type="button" className="btn sm ghost" onClick={() => void load(true)}>
            Reload from disk
          </button>
          <button type="button" className="btn sm" onClick={() => void save(true)}>
            Overwrite
          </button>
        </div>
      )}
      <div className="fill editor-body">
        <CodeEditor
          docKey={`${key}:${rev}`}
          value={text}
          path={path}
          marks={marks}
          initialSelection={rev === 1 ? destination : undefined}
          onImport={followImport}
          onChange={(v) => {
            setText(v);
            if (v === current.current.file?.content) drafts.delete(key);
            else drafts.set(key, v);
            onDirty(v !== current.current.file?.content);
          }}
          onSave={() => void save()}
          onCursor={setCursor}
          onSelectionMenu={selectionMenu}
        />
      </div>
      <div className="row t3 xs editor-status" data-testid="editor-status">
        <span>{lang}</span>
        <span>UTF-8</span>
        <span>{eol}</span>
        <span>
          Ln {cursor.line}, Col {cursor.col}
        </span>
        <span className="sp" />
        {dirty && (
          <button type="button" className="btn sm pri" onClick={() => void save()} data-testid="save-btn">
            Save <span className="k">⌘S</span>
          </button>
        )}
        <span>⌘F find</span>
      </div>
      {ask.layer}
    </>
  );
}
