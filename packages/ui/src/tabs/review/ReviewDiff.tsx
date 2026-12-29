import { type ComponentProps, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Modal } from '../../design/Modal.tsx';
import { CodeEditor } from '../../domains/git/CodeEditor.tsx';
import { type DiffNavigation, DiffView } from '../../domains/git/DiffView.tsx';
import { useDiffSource, useImportLookup } from '../../domains/git/data.ts';
import type { Destination } from '../../domains/git/importDefinition.ts';
import { useAskAi } from '../../domains/sessions/components/AskAi.tsx';
import { useApp } from '../../state/app.tsx';
import { useReviewDraft } from './EditorPane.tsx';
import { type Comparison, reviewSources, type Source, type Version, versionLabel } from './reviewSources.ts';

export type DefinitionTarget = Destination & { version: Version };

// Preserve copy and Ask AI when a right-click also selects the word under the pointer.
export function ReviewCode({ version, ...props }: ComponentProps<typeof CodeEditor> & { version: Version }) {
  const ask = useAskAi({ path: props.path, version: versionLabel(version) });
  return (
    <>
      <CodeEditor
        {...props}
        onSelectionMenu={(event, sel) =>
          ask.open(
            event,
            { text: sel.text, lines: { from: sel.fromLine, to: sel.toLine } },
            sel.goToDefinition ? [{ label: 'Go to Definition', run: sel.goToDefinition }] : [],
          )
        }
      />
      {ask.layer}
    </>
  );
}

/** Snapshots never open the editable checkout. Follow imports within this same revision. */
export function DefinitionDialog({ target, onClose }: { target: DefinitionTarget; onClose: () => void }) {
  const { repo } = useApp();
  const [to, setTo] = useState<Destination>(target);
  const version = target.version;
  const revision = version === 'worktree' ? undefined : version;
  const { text, loading } = useDiffSource(to.path, revision);
  const lookup = useImportLookup(repo?.id ?? '', to.path, undefined, revision);
  const matches =
    text !== undefined && text.replace(/\r\n?/g, '\n').slice(to.from, to.from + to.name.length) === to.name;
  return (
    <Modal
      title={<span className="ell">{to.path}</span>}
      lead={`${versionLabel(version)} · Read only`}
      onClose={onClose}
      closeButton
      size="xl"
      testId="review-definition"
    >
      <div className="review-definition">
        {matches ? (
          <ReviewCode
            version={version}
            docKey={JSON.stringify([to.path, to.from])}
            value={text}
            path={to.path}
            initialSelection={to}
            lookup={lookup}
            readOnly
            onImport={(to) => setTo(to)}
          />
        ) : (
          <p className="t2">
            {loading ? 'Loading definition…' : 'This definition is no longer available in this version.'}
          </p>
        )}
      </div>
    </Modal>
  );
}

function useNavigation(
  repoId: string,
  source: Source | undefined,
  open: (to: DefinitionTarget) => void,
  onDefinition?: (to: Destination) => void,
) {
  const path = source?.path;
  const version = source?.version;
  const revision = version === 'worktree' ? undefined : version;
  const draft = useReviewDraft(repoId);
  const local = path && version === 'worktree' ? draft(path) : undefined;
  const { text, loading } = useDiffSource(local === undefined ? path : undefined, revision);
  const content = local ?? text;
  const lookup = useImportLookup(repoId, path ?? '', version === 'worktree' ? draft : undefined, revision);
  const checking = useSyncExternalStore(lookup.subscribe, lookup.loading, lookup.loading);
  const navigation = useMemo<DiffNavigation | undefined>(() => {
    if (!path || !version || !content) return;
    return {
      path,
      source: content,
      lookup,
      open: (to: Destination) => {
        if (version === 'worktree' && onDefinition) onDefinition(to);
        else open({ ...to, version });
      },
    };
  }, [path, version, content, lookup, open, onDefinition]);
  return { navigation, loading: loading || checking };
}

type Props = Omit<ComponentProps<typeof DiffView>, 'before' | 'after'> & {
  comparison: Comparison;
  active?: boolean;
  onDefinition?: (to: Destination) => void;
};

export function ReviewDiff(props: Props) {
  const { repo } = useApp();
  // Reset pending lookups and menus on a side change even if the filename and text match.
  return (
    <Patch
      key={JSON.stringify([repo?.id, props.file.path, props.comparison])}
      {...props}
      repoId={repo?.id ?? ''}
    />
  );
}

function Patch({ comparison, onDefinition, repoId, active = true, ...props }: Props & { repoId: string }) {
  const [target, open] = useState<DefinitionTarget>();
  const close = useCallback(() => open(undefined), []);
  // The key above binds this instance to its comparison. Keep revision objects stable across renders.
  const [fixed] = useState(comparison);
  const { before, after } = useMemo(() => reviewSources(props.file, fixed), [props.file, fixed]);
  const left = useNavigation(repoId, active ? before : undefined, open);
  const right = useNavigation(repoId, active ? after : undefined, open, onDefinition);
  return (
    <>
      <DiffView
        {...props}
        before={left.navigation}
        after={right.navigation}
        loadingDefinitions={left.loading || right.loading}
      />
      {target && <DefinitionDialog target={target} onClose={close} />}
    </>
  );
}
