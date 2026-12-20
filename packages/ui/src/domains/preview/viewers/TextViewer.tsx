import { Empty } from '../../../design/layout.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

/** Explicit source links only. Keep the editor's size limit and render as inert, selectable text. */
export function TextViewer({ item, url }: ViewerProps) {
  const large = item.size > 10_000_000;
  const { data, error } = useFetched<string>(large ? undefined : url, 'text');
  if (large) return <Empty>This file is too large to preview. Open it externally.</Empty>;
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  if (data === undefined) return <Empty>Opening…</Empty>;
  if (data.includes('\0')) return <Empty>This is a binary file. Open it externally.</Empty>;
  return (
    <div className="fill pv-pad">
      <pre className="term pv-src" data-file-text>
        {data}
      </pre>
    </div>
  );
}
