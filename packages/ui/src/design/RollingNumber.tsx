import { useLayoutEffect, useRef } from 'react';
import { reducedMotion } from './motion.ts';

/** One piece of a shown value: a digit that rolls, or text that stays put. */
export type RollPart = { key: string; digit: number } | { key: string; text: string };

/**
 * Split "+1.2M" into digits and the text between them. Digits are keyed from the right, so when 99 becomes 100
 * the ones stay the ones and a new digit appears on the left, instead of every digit changing place.
 */
export function rollParts(value: number | string): RollPart[] {
  const runs = String(value).match(/[0-9]|[^0-9]+/g) ?? [];
  let left = runs.filter((r) => /^[0-9]$/.test(r)).length;
  return runs.map((r) => {
    if (!/^[0-9]$/.test(r)) return { key: `t${left}`, text: r };
    left -= 1;
    return { key: `d${left}`, digit: Number(r) };
  });
}

/**
 * A number whose digits roll to their new value when it changes while it is on screen (`.rn`). Takes a number
 * or an already formatted string ("41%", "+12", "127k", "1/4"); text without digits is shown as it is. Nothing
 * moves when it first appears or with reduced motion. Screen readers, search and copy get the plain value.
 *
 * Use it for counts that change now and then. Not for clocks and countdowns (they would never stand still),
 * identifiers, or rows in long lists. Where the same place can show another thing's number (another
 * repository), give it a `key` so it is replaced instead of rolled.
 */
export function RollingNumber({ value, className }: { value: number | string; className?: string }) {
  return (
    <span className={className ? `rn ${className}` : 'rn'}>
      <span className="vh">{value}</span>
      <span className="rn-v" aria-hidden="true">
        {rollParts(value).map((p) =>
          'digit' in p ? (
            <RollingDigit key={p.key} digit={p.digit} />
          ) : (
            <span key={p.key} className="rn-t" data-t={p.text} />
          ),
        )}
      </span>
    </span>
  );
}

// The current glyph always occupies its natural line box. Only the transition has a
// transform, so rounding fractional line heights cannot accumulate across digits.
function RollingDigit({ digit }: { digit: number }) {
  const face = useRef<HTMLSpanElement>(null);
  const previous = useRef(digit);
  useLayoutEffect(() => {
    const node = face.current;
    const from = previous.current;
    previous.current = digit;
    return rollDigit(node, from, digit);
  }, [digit]);
  return (
    <span className="rn-d">
      <span className="rn-face" ref={face} data-digit={digit} />
    </span>
  );
}

export function rollDigit(node: HTMLSpanElement | null, from: number, digit: number) {
  if (from === digit || !node?.animate || reducedMotion()) return;
  node.dataset.from = String(from);
  const roll = node.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], {
    duration: 210,
    easing: 'cubic-bezier(.4,.2,.7,1)',
  });
  roll.onfinish = () => {
    delete node.dataset.from;
  };
  return () => {
    roll.onfinish = null;
    roll.cancel();
    delete node.dataset.from;
  };
}
