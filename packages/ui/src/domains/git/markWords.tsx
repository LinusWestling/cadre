import { cloneElement, isValidElement, type ReactNode } from 'react';
import type { Ranges } from './wordDiff.ts';
import './wordDiff.css';

type Props = { children?: ReactNode; text?: unknown };

const length = (node: ReactNode): number => {
  if (typeof node === 'string') return node.length;
  if (Array.isArray(node)) return node.reduce<number>((n, child) => n + length(child), 0);
  if (!isValidElement<Props>(node)) return 0;
  return typeof node.props.text === 'string' ? node.props.text.length : length(node.props.children);
};

/** Wrap `ranges` of already coloured code in `<mark>`, keeping its elements and its text. */
export function markWords(code: ReactNode, ranges: Ranges): ReactNode {
  let at = 0;
  function walk(node: ReactNode): ReactNode {
    if (Array.isArray(node)) return node.map(walk);
    const from = at;
    if (typeof node === 'string') {
      at += node.length;
      const out: ReactNode[] = [];
      let done = 0;
      for (const [a, b] of ranges) {
        const start = Math.max(a - from, done);
        const end = Math.min(b - from, node.length);
        if (end <= start) continue;
        if (start > done) out.push(node.slice(done, start));
        out.push(<mark key={from + start}>{node.slice(start, end)}</mark>);
        done = end;
      }
      if (!out.length) return node;
      if (done < node.length) out.push(node.slice(done));
      return out;
    }
    if (!isValidElement<Props>(node)) return node;
    // A clickable call draws its own text, so it is marked whole.
    if (typeof node.props.text === 'string') {
      at += node.props.text.length;
      return ranges.some(([a, b]) => a < at && b > from) ? <mark key={node.key}>{node}</mark> : node;
    }
    const end = from + length(node);
    if (!ranges.some(([a, b]) => a < end && b > from)) {
      at = end;
      return node;
    }
    return cloneElement(node, undefined, walk(node.props.children));
  }
  return walk(code);
}
