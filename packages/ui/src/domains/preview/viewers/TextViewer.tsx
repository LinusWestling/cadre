import { useReady } from '../../../design/hooks/useHandover.ts';
import { Empty } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { requestPreview } from '../../../state/previewLink.ts';
import { CodeEditor } from '../../git/CodeEditor.tsx';
import { useImportLookup } from '../../git/data.ts';
import { languageFor } from '../../git/languages.ts';
import { useAskAi } from '../../sessions/components/AskAi.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

/** Explicit source links only. Keep the editor's size limit and render as inert, selectable text. */
export function TextViewer({ item, url, onReady }: ViewerProps) {
  const { api, toast } = useApp();
  const lookup = useImportLookup(item.repoId, item.path);
  const ask = useAskAi({ path: item.path });
  const large = item.size > 10_000_000;
  const { data, error } = useFetched<string>(large ? undefined : url, 'text');
  useReady(onReady, large || data !== undefined || !!error);
  if (large) return <Empty>This file is too large to preview. Open it externally.</Empty>;
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  if (data === undefined) return <Empty>Opening…</Empty>;
  if (data.includes('\0')) return <Empty>This is a binary file. Open it externally.</Empty>;
  if (languageFor(item.path))
    return (
      <>
        <CodeEditor
          readOnly
          initialSelection={item.selection}
          lookup={item.chatUrl ? undefined : lookup}
          onImport={async ({ path, from, name }, live) => {
            const files = await api.call('preview.list', { repoId: item.repoId, target: path });
            if (!live()) return;
            const file = files.find((f) => f.path === path);
            if (file) requestPreview({ ...file, selection: { from, name } });
            else toast(`Couldn’t preview ${path}`, 'info');
          }}
          docKey={url}
          path={item.path}
          value={data}
          onSelectionMenu={(event, selection) =>
            ask.open(
              event,
              {
                text: selection.text,
                lines: { from: selection.fromLine, to: selection.toLine },
              },
              selection.goToDefinition ? [{ label: 'Go to Definition', run: selection.goToDefinition }] : [],
            )
          }
        />
        {ask.layer}
      </>
    );
  return (
    <div className="fill pv-pad">
      <pre className="term pv-src" data-file-text>
        {data}
      </pre>
    </div>
  );
}
