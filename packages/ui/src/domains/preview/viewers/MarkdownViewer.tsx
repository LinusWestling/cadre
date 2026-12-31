import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useEffect, useMemo, useState } from 'react';
import { Segmented } from '../../../design/controls.tsx';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('rel', 'noopener noreferrer');
    node.setAttribute('target', '_blank');
  }
});

/** Markdown → HTML → DOMPurify (no scripts, no event handlers, no iframes/forms). */
export const renderMarkdown = (md: string): string =>
  DOMPurify.sanitize(marked.parse(md, { async: false, gfm: true }) as string, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'iframe'],
  });

export function MarkdownViewer({ url, setTools, onReady }: ViewerProps) {
  const { setTab } = useApp();
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const { data, error } = useFetched<string>(url, 'text');
  const html = useMemo(() => (data === undefined ? '' : renderMarkdown(data)), [data]);
  useEffect(() => {
    setTools(
      <>
        <Segmented
          value={mode}
          onChange={setMode}
          ariaLabel="View"
          options={[
            { value: 'rendered', label: 'Rendered' },
            { value: 'source', label: 'Source' },
          ]}
        />
        <button type="button" className="btn sm" onClick={() => setTab('review')}>
          <Icon name="edit" size="s" />
          Edit
        </button>
      </>,
    );
  }, [mode, setTab, setTools]);
  useReady(onReady, data !== undefined || !!error);
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  if (mode === 'source')
    return (
      <div className="fill pv-scroll">
        {/* data-file-text: the text is the file itself, so a selection knows its lines (Ask AI). */}
        <pre className="term pv-src" data-file-text>
          {data}
        </pre>
      </div>
    );
  return (
    <div className="fill pv-pad">
      <div
        className="paper md pv-doc"
        data-testid="pv-md"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by DOMPurify in renderMarkdown
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
