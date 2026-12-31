import DOMPurify from 'dompurify';
import { useEffect, useState } from 'react';
import { Segmented } from '../../../design/controls.tsx';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Empty } from '../../../design/layout.tsx';
import { useFetched } from '../useSignedUrl.ts';
import { Grid, GridFilter } from './Grid.tsx';
import type { ViewerProps } from './types.ts';

/**
 * Office files render locally, read-only and approximately (decision: lightweight converters,
 * no LibreOffice, no upload): DOCX via mammoth (sanitised HTML), XLSX as grids with sheet tabs,
 * PPTX as an outline of slide text. Anything else falls back to the Open externally button.
 */
export function OfficeViewer({ item, url, setTools, onReady }: ViewerProps) {
  const ext = item.path.split('.').pop()?.toLowerCase();
  const bytes = useFetched<ArrayBuffer>(url, 'buffer');
  const [html, setHtml] = useState<string>();
  const [sheets, setSheets] = useState<{ name: string; rows: string[][] }[]>();
  const [slides, setSlides] = useState<string[][]>();
  const [sheet, setSheet] = useState(0);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string>();

  useEffect(() => {
    const buf = bytes.data;
    if (!buf) return;
    let live = true;
    (async () => {
      if (ext === 'docx') {
        const mammoth = await import('mammoth');
        const r = await mammoth.convertToHtml({ arrayBuffer: buf });
        if (live) setHtml(DOMPurify.sanitize(r.value, { USE_PROFILES: { html: true } }));
      } else if (ext === 'xlsx') {
        const { readXlsx } = await import('./office.ts');
        const s = await readXlsx(buf);
        if (live) setSheets(s);
      } else if (ext === 'pptx') {
        const { readPptx } = await import('./office.ts');
        const s = await readPptx(buf);
        if (live) setSlides(s);
      } else setErr('This Office format is not supported. Use Open externally.');
    })().catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [bytes.data, ext]);

  useEffect(() => {
    setTools(
      <>
        {sheets && <GridFilter value={filter} onChange={setFilter} />}
        <span className="chip">approximate layout</span>
      </>,
    );
  }, [sheets, filter, setTools]);

  useReady(onReady, !!(err || bytes.error || sheets || slides || html !== undefined));
  if (err || bytes.error) return <Empty tone="t2">Could not render this file: {err ?? bytes.error}</Empty>;
  if (sheets)
    return (
      <>
        <div className="row pv-sheets">
          <Segmented
            value={String(sheet)}
            onChange={(v) => setSheet(Number(v))}
            ariaLabel="Sheet"
            options={sheets.map((s, i) => ({ value: String(i), label: s.name }))}
          />
        </div>
        <Grid rows={sheets[sheet]?.rows ?? []} filter={filter} />
      </>
    );
  if (slides)
    return (
      <div className="fill pv-pad" data-testid="pv-office">
        <div className="stack pv-slides">
          {slides.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: slides are positional
            <div key={i} className="paper pv-slide">
              <div className="t3 xs">Slide {i + 1}</div>
              <h2>{s[0] ?? '(empty slide)'}</h2>
              {s.slice(1).map((line, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
                <p key={j}>{line}</p>
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  if (html === undefined) return <Empty>Rendering…</Empty>;
  return (
    <div className="fill pv-pad">
      <div
        className="paper pv-doc docx"
        data-testid="pv-office"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by DOMPurify above
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
