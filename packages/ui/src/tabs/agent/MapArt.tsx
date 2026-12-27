import { memo } from 'react';

// Project a warped Fibonacci sphere once. The handoff moves its container,
// without rebuilding particles or running a canvas loop on an idle session.
const points = Array.from({ length: 640 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 640,
    r = Math.sqrt(1 - y * y),
    a = i * 2.399963,
    z = r * Math.cos(a),
    x = r * Math.sin(a);
  const b = Math.sin(4 * y + x * 2.4) * 0.26;
  return (
    <circle
      key={y}
      cx={x * 71}
      cy={(y * Math.cos(b) - z * Math.sin(b)) * 71}
      r={1.37 + z * 0.84}
      opacity={0.6 + z * 0.39}
    />
  );
});
const ticks = Array.from({ length: 100 }, (_, n) => (
  <path
    key={`tick-${(n * 3.6).toFixed(1)}`}
    d={n % 5 ? 'M0 -88v2' : 'M0 -88v6'}
    transform={`rotate(${n * 3.6})`}
    opacity={n % 5 ? 0.28 : 0.65}
  />
));
export const Core = memo(function Core({ small = false }: { small?: boolean }) {
  return (
    <svg className={small ? 'am-seed' : 'am-core'} viewBox="-101 -101 202 202" aria-hidden="true">
      <g fill="currentColor">{small ? points.filter((_, i) => i % 4 === 0) : points}</g>
      <g stroke="currentColor" fill="none">
        {!small && ticks}
        <circle r="96" opacity=".23" />
        <path d="M-91 -31A96 96 0 0 1 -42 -86M63 72A96 96 0 0 1 10 95" strokeWidth="2" />
      </g>
      <circle cx="60" cy="-75" r="3" fill="currentColor" />
    </svg>
  );
});

const point = (x: number, z: number) =>
  [
    x * 5 + z * 2 + 2,
    43 +
      z * 1.6 -
      29 * Math.exp(-((x - 8) ** 2 + (z - 4) ** 2) / 14) -
      15 * Math.exp(-((x - 13) ** 2 + (z - 6) ** 2) / 8) -
      12 * Math.exp(-((x - 3) ** 2 + (z - 3) ** 2) / 7),
  ]
    .map((n) => n.toFixed(1))
    .join(',');
const mesh = Array.from({ length: 27 }, (_, j) => {
  const d =
    'M' +
    Array.from({ length: j < 11 ? 16 : 11 }, (_, k) => (j < 11 ? point(k, j) : point(j - 11, k))).join('L');
  return <path key={d} d={d} opacity={j < 11 ? 1 : 0.5} />;
});
const waves = Array.from({ length: 14 }, (_, j) => {
  const d = `M2 ${35 + j * 1.6} C26 ${-12 + j * 3} 36 ${80 - j * 1.8} 54 ${29 + j * 1.2} S86 ${12 + j * 2} 99 ${32 + j * 1.4}`;
  return <path key={d} d={d} opacity={0.92 - j * 0.04} />;
});
const route = (
  <>
    {Array.from({ length: 7 }, (_, j) => (
      <path key={`route-${(j * 13).toFixed()}`} opacity=".24" d={`M${j * 13} 60q-12-28 7-31t15-29`} />
    ))}
    <path strokeDasharray="3 3" strokeWidth="1.7" d="M9 46Q28 52 42 46T31 32Q8 19 39 19T71 31Q92 36 88 11" />
    <circle cx="9" cy="46" r="4" fill="currentColor" />
    <circle cx="88" cy="11" r="3" fill="currentColor" />
    <circle cx="88" cy="11" r="8" />
  </>
);
export function Art({ tone }: { tone: string }) {
  return (
    <svg
      className="am-art"
      viewBox="0 0 100 65"
      fill="none"
      stroke="currentColor"
      strokeWidth=".85"
      aria-hidden="true"
    >
      {tone === 'quiet' ? mesh : tone === 'working' ? waves : route}
    </svg>
  );
}
