import type { ReactNode } from 'react';

import { TOKEN } from './fallback.ts';

/** Tiny syntax colouring for diff lines (the wireframe's `hl()`): comments, strings, keywords, numbers. */
export function highlight(line: string): ReactNode {
  if (line === '') return ' ';
  if (line.length > 600) return line;
  const out: ReactNode[] = [];
  let last = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(line); m; m = TOKEN.exec(line)) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const cls = m[1] ? 'com' : m[2] ? 'str' : m[3] ? 'kw' : 'num';
    out.push(
      <span key={m.index} className={cls}>
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
    if (m[0].length === 0) TOKEN.lastIndex++;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}
