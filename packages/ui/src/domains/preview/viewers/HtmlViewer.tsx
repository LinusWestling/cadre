import type { MethodResult } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useEvent } from '../../../api/hooks.ts';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { missingText } from './html.ts';
import type { ViewerProps } from './types.ts';

/**
 * An HTML file with the scripts, styles, images and fonts beside it. The daemon serves them on an origin of their
 * own (`preview.page`), in a `sandbox="allow-scripts"` frame: the page has an opaque origin and no storage, network
 * or access to the app. Server-backed pages need the dev server.
 * Do not set color-scheme on the iframe: a scheme differing from the app's makes Chromium paint an opaque
 * canvas over the page's own body background (blank white iframe in dark theme).
 */
export function HtmlViewer({ item, onReady }: ViewerProps) {
  const { api, conn } = useApp();
  const { repoId, path, chatUrl } = item;
  const [page, setPage] = useState<MethodResult<'preview.page'>>();
  const [error, setError] = useState<string>();
  const [missing, setMissing] = useState<{ pageId: string; files: string[] }>();
  useEvent('preview.missing', setMissing);
  // Again after a reconnect: a restarted daemon no longer knows the page.
  useEffect(() => {
    if (conn !== 'open') return;
    let live = true;
    api.call('preview.page', chatUrl ? { chatUrl } : { repoId, path }).then(
      (opened) => {
        if (!live) return;
        setPage(opened);
        setError(undefined);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [api, conn, repoId, path, chatUrl]);
  const failed = !page && !!error;
  useReady(onReady, failed);
  if (failed) return <Empty tone="t2">Could not load: {error}</Empty>;
  const files = missing && missing.pageId === page?.id ? missing.files : [];
  return (
    <>
      {files.length > 0 && (
        <div className="banner warn" role="status" title={files.join('\n')} data-testid="pv-html-missing">
          <Icon name="warn" size="s" />
          <span className="ell">{missingText(files)}</span>
        </div>
      )}
      <div className="fill pv-on-paper">
        {page && (
          <iframe
            key={page.id}
            title="HTML preview"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={page.url}
            onLoad={onReady}
            data-testid="pv-html"
            className="pv-iframe"
          />
        )}
      </div>
    </>
  );
}
