import { HTTP } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Empty } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { showChatHtml } from '../../sessions/deviceHtml.ts';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

/** Elements whose relative URL points at another file of the repo (images, styles, media). */
const ASSETS: Array<[string, string]> = [
  ['img[src]', 'src'],
  ['source[src]', 'src'],
  ['link[rel~="stylesheet"][href]', 'href'],
  ['link[rel~="icon"][href]', 'href'],
];

const isRelative = (v: string) => v !== '' && !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(v);

/** Resolve `ref` against the HTML file's folder inside the repo; null when it leaves the repo. */
function repoPath(file: string, ref: string): string | null {
  const parts = file.split('/').slice(0, -1);
  for (const seg of ref.split(/[?#]/)[0]?.split('/') ?? []) {
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

const MAX_ASSET = 3 * 1024 * 1024;

/**
 * Inline the page's relative images and stylesheets so a page that links ./chart.png or ./style.css shows
 * them. The sandboxed preview has an opaque origin and the file server answers cross-origin requests with
 * CORP same-origin, so the assets are fetched here (same origin) and embedded as data: URLs / <style>.
 * Anything missing, too big or outside the repo is left as written.
 */
async function withAssets(
  html: string,
  file: string,
  fetchAsset: (path: string) => Promise<Blob>,
): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const jobs: Array<Promise<void>> = [];
  const cache = new Map<string, Promise<Blob | null>>();
  const load = (p: string) => {
    let b = cache.get(p);
    if (!b) {
      b = fetchAsset(p).then(
        (x) => (x.size <= MAX_ASSET ? x : null),
        () => null,
      );
      cache.set(p, b);
    }
    return b;
  };
  const toDataUrl = (b: Blob) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result as string);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(b);
    });
  for (const [sel, attr] of ASSETS) {
    for (const el of doc.querySelectorAll(sel)) {
      const v = el.getAttribute(attr) ?? '';
      if (!isRelative(v)) continue;
      const p = repoPath(file, v);
      if (!p) continue;
      jobs.push(
        load(p).then(async (blob) => {
          if (!blob) return;
          if (el.tagName === 'LINK' && /stylesheet/i.test(el.getAttribute('rel') ?? '')) {
            const style = doc.createElement('style');
            style.textContent = await blob.text();
            el.replaceWith(style);
          } else if (el.tagName === 'LINK' || el.tagName === 'IMG' || el.tagName === 'SOURCE') {
            el.setAttribute(attr, await toDataUrl(blob));
          }
        }),
      );
    }
  }
  if (jobs.length === 0) return html;
  await Promise.all(jobs);
  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

/**
 * Static HTML preview in the daemon's isolated frame (`HTTP.chatHtmlFrame`, shared with the phone chat viewer):
 * the page runs in a `sandbox="allow-scripts"` child with an opaque origin and inherits that frame's CSP, so its
 * inline scripts run (JS-drawn prototypes render) while it has no storage, network or access to the app.
 * Script files and server-backed pages need the dev server.
 * Do not set color-scheme on the iframe: a scheme differing from the app's makes Chromium paint an opaque
 * canvas over the page's own body background (blank white iframe in dark theme).
 */
export function HtmlViewer({ url, item, onReady }: ViewerProps) {
  const { api, repo } = useApp();
  const { data, error } = useFetched<string>(url, 'text');
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const loaded = useRef(false);
  // A changed file (same frame) replaces the page in place; the first page is written on load.
  useEffect(() => {
    if (html != null && frame.current && loaded.current && !showChatHtml(frame.current, html))
      setFailed(true);
  }, [html]);
  useEffect(() => {
    if (data == null || !repo) return;
    let live = true;
    setHtml(null);
    setFailed(false);
    if (item.chatUrl) {
      // A file-only grant cannot resolve assets against an unrelated workspace.
      setHtml(data);
      return;
    }
    withAssets(data, item.path, async (p) => {
      const { url: u } = await api.call('preview.url', { repoId: repo.id, path: p });
      const r = await fetch(u);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.blob();
    }).then(
      (h) => live && setHtml(h),
      () => live && setHtml(data),
    );
    return () => {
      live = false;
    };
  }, [data, api, repo, item.path, item.chatUrl]);
  useReady(onReady, !!error || failed);
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  if (failed)
    return <Empty tone="t2">Could not open the isolated viewer. Reload the app and try again.</Empty>;
  // Mount the iframe only once the HTML is here, keyed on the file, so each file gets a fresh frame.
  return (
    <div className="fill pv-on-paper">
      {html == null ? null : (
        <iframe
          key={url}
          ref={(el) => {
            if (frame.current !== el) loaded.current = false;
            frame.current = el;
          }}
          title="HTML preview"
          referrerPolicy="no-referrer"
          src={HTTP.chatHtmlFrame}
          onLoad={(e) => {
            loaded.current = true;
            if (!showChatHtml(e.currentTarget, html)) return setFailed(true);
            onReady();
          }}
          data-testid="pv-html"
          className="pv-iframe"
        />
      )}
    </div>
  );
}
