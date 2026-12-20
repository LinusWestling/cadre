import { Empty } from '../../../design/layout.tsx';
import { CodeEditor } from '../../git/CodeEditor.tsx';
import { languageFor } from '../../git/languages.ts';
import { useAskAi } from '../../sessions/components/AskAi.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

/** Explicit source links only. Keep the editor's size limit and render as inert, selectable text. */
export function TextViewer({ item, url }: ViewerProps) {
  const ask = useAskAi({ path: item.path });
  const large = item.size > 10_000_000;
  const { data, error } = useFetched<string>(large ? undefined : url, 'text');
  if (large) return <Empty>This file is too large to preview. Open it externally.</Empty>;
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  if (data === undefined) return <Empty>Opening…</Empty>;
  if (data.includes('\0')) return <Empty>This is a binary file. Open it externally.</Empty>;
  if (languageFor(item.path))
    return (
      <>
        <CodeEditor
          readOnly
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
