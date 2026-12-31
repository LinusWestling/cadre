import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** pdf.js (lazy-loaded). Pages render to canvases; text is extracted for search. Read-only. */
export function PdfViewer({ url, setTools, onReady }: ViewerProps) {
  const bytes = useFetched<ArrayBuffer>(url, 'buffer');
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [err, setErr] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<number[]>([]);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const buf = bytes.data;
    if (!buf) return;
    let live = true;
    let loaded: { destroy(): Promise<void> } | null = null;
    (async () => {
      const pdfjs = await import('pdfjs-dist');
      const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      pdfjs.GlobalWorkerOptions.workerSrc = worker;
      const task = pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) });
      loaded = task;
      const d = await task.promise;
      if (live) setDoc(d);
    })().catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
      void loaded?.destroy();
    };
  }, [bytes.data]);

  // Render every page at the current zoom into its canvas (lazy: only when scrolled near).
  useEffect(() => {
    if (!doc || !host.current) return;
    const el = host.current;
    let cancelled = false;
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          const slot = en.target as HTMLElement;
          const n = Number(slot.dataset.page);
          if (en.isIntersecting) {
            if (slot.dataset.zoom !== String(zoom)) {
              slot.dataset.zoom = String(zoom);
              void doc.getPage(n).then(async (pg) => {
                if (cancelled) return;
                const vp = pg.getViewport({ scale: zoom * (window.devicePixelRatio || 1) * 1.2 });
                const canvas = slot.querySelector('canvas') as HTMLCanvasElement;
                canvas.width = vp.width;
                canvas.height = vp.height;
                canvas.style.width = `${vp.width / (window.devicePixelRatio || 1)}px`;
                canvas.style.height = `${vp.height / (window.devicePixelRatio || 1)}px`;
                const ctx2d = canvas.getContext('2d');
                if (ctx2d) await pg.render({ canvasContext: ctx2d, canvas, viewport: vp }).promise;
                if (!cancelled) onReady();
              });
            }
          }
        }
      },
      { root: el, threshold: [0, 0.4, 0.8], rootMargin: '400px 0px' },
    );
    for (const slot of el.querySelectorAll('[data-page]')) io.observe(slot);
    return () => {
      cancelled = true;
      io.disconnect();
    };
  }, [doc, zoom, onReady]);

  const goto = useCallback(
    (n: number) => host.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: 'start' }),
    [],
  );
  const runSearch = useCallback(
    async (q: string) => {
      setQuery(q);
      if (!doc || !q.trim()) return setHits([]);
      const found: number[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const text = (await (await doc.getPage(i)).getTextContent()).items
          .map((t) => ('str' in t ? t.str : ''))
          .join(' ');
        if (text.toLowerCase().includes(q.toLowerCase())) found.push(i);
      }
      setHits(found);
      if (found[0]) goto(found[0]);
    },
    [doc, goto],
  );

  useEffect(() => {
    setTools(
      <>
        <span className="t3 xs">{doc ? `page ${page} of ${doc.numPages}` : ''}</span>
        <span className="seg">
          <button type="button" onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)] ?? z)}>
            −
          </button>
          <span className="on">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)] ?? z)}
          >
            +
          </button>
        </span>
        {searching ? (
          <label className="in pv-find">
            <Icon name="search" size="s" />
            <input
              // biome-ignore lint/a11y/noAutofocus: opened by the user's click on the search button
              autoFocus
              value={query}
              onChange={(e) => void runSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && hits.length)
                  goto(hits[(hits.indexOf(page) + 1) % hits.length] ?? hits[0] ?? 1);
              }}
              placeholder="Find in PDF…"
              className="bare grow"
            />
            <span className="t3 xs">{query ? `${hits.length} pages` : ''}</span>
          </label>
        ) : (
          <IconButton icon="search" label="Search" size="s" ghost onClick={() => setSearching(true)} />
        )}
      </>,
    );
  }, [doc, page, zoom, searching, query, hits, setTools, goto, runSearch]);

  useReady(onReady, !!(err || bytes.error));
  if (err || bytes.error) return <Empty tone="t2">Could not open this PDF: {err ?? bytes.error}</Empty>;
  if (!doc) return <Empty>Loading PDF…</Empty>;
  return (
    <div
      className="fill pv-pdf"
      ref={host}
      data-testid="pv-pdf"
      onScroll={(e) => {
        const top = e.currentTarget.getBoundingClientRect().top;
        for (const slot of e.currentTarget.querySelectorAll<HTMLElement>('[data-page]')) {
          if (slot.getBoundingClientRect().bottom > top + 80) return setPage(Number(slot.dataset.page));
        }
      }}
    >
      <div className="pv-pdf-pages">
        {Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (
          <div key={n} data-page={n} className="pv-pdf-page">
            <canvas />
          </div>
        ))}
      </div>
    </div>
  );
}
