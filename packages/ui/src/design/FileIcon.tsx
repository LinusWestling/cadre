import type { PreviewKind } from '@aieditor/shared';
import { fileIconType } from './fileIcon.ts';

const MARKS = {
  markdown: 'M5.5 15v-6l2.5 3 2.5-3v6m4-6v6m-2-2 2 2 2-2',
  html: 'm8 9-3 3 3 3m6-6 3 3-3 3m-2-8-2 10',
  pdf: 'M11 7c1 4 2 6 6 7-5-1-8 0-11 2 3-3 4-6 5-9Z',
  image: 'M5.5 7h11v10h-11Zm0 8 3.5-3.5 2.5 2.5 2-2 3 3M13 10h.1',
  svg: 'M6 16C6 10 10 6 16 6M6 16h.1M16 6h.1M6 9h.1m7 7h.1M6 9h7v7',
  sheet: 'M5.5 7h11v10h-11Zm0 3.5h11m-11 3h11M10 10.5V17',
  word: 'M6 7h5v5H6Zm7 1h3m-3 3h3m-10 4h10m-10 3h7',
  slides: 'M5.5 6.5h11v8h-11Zm5.5 8v3m-2.5 0h5m-5-5 2-2.5 2 1.5 2-2.5',
  video: 'M5.5 7h11v10h-11Zm4 2.5 4 2.5-4 2.5Z',
  audio: 'M5.5 11v2M8 9v6m3-8v10m3-8v6m2.5-4v2',
  file: 'M7 6.5h5l3 3v8H7Zm5 0v3h3m-5 3h2m-2 2.5h2',
} satisfies Record<ReturnType<typeof fileIconType>, string>;

/** Decorative file type mark. Pair it with a visible file name. */
export function FileIcon({ kind, path, size = 16 }: { kind: PreviewKind; path: string; size?: 16 | 40 }) {
  const type = fileIconType(kind, path);
  return (
    <svg
      aria-hidden="true"
      className="file-icon"
      data-type={type}
      width={size}
      height={size}
      viewBox="0 0 22 22"
    >
      <rect x="1" y="1" width="20" height="20" rx="4" className="file-icon-plate" />
      <path
        d={MARKS[type]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
