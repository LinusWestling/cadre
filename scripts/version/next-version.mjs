// Picks the version a push to main or beta releases as (D43, D140). Run by .github/workflows/version.yml:
//   PR_BODY="<description of the merged PR>" node scripts/version/next-version.mjs [beta]   -> prints X.Y.Z[-beta.N]
// A line "Version: X.Y.Z" in the PR description wins when it is newer than the latest release;
// otherwise the latest vX.Y.Z tag's patch number goes up by one.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** [major, minor, patch] or null for anything that is not a plain X.Y.Z with parts that can count up. */
export function parse(v) {
  const m = SEMVER.exec(v.trim());
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Each part must still count up by one exactly (JavaScript numbers lose precision past 2^53).
  return parts.every((n) => Number.isSafeInteger(n + 1)) ? parts : null;
}

export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** The version the PR description asks for ("Version: 0.2.0"), or null. */
export function suggested(body) {
  const m = /^[\s>*_-]*version\s*[*_]*:[*_]*\s*`?(v?\d+\.\d+\.\d+)`?\s*$/im.exec(body ?? '');
  return m ? parse(m[1]) : null;
}

/** Next release from the existing tags and the merged PR's description. */
export function nextVersion(tags, body) {
  const latest = tags.map(parse).filter(Boolean).sort(compare).at(-1) ?? [0, 0, 0];
  const wish = suggested(body);
  if (wish && compare(wish, latest) > 0) return { version: wish.join('.'), from: 'pr' };
  const [major, minor, patch] = latest;
  return { version: `${major}.${minor}.${patch + 1}`, from: wish ? 'ignored-not-newer' : 'patch' };
}

const BETA = /^v?(\d+\.\d+\.\d+)-beta\.(\d+)$/;

/** The betas that lead up to a release nobody has yet: `{ base, n }`, newest last. */
function openBetas(tags, latest) {
  return tags
    .map((tag) => BETA.exec(tag.trim()))
    .filter(Boolean)
    .map((m) => ({ base: parse(m[1]), n: Number(m[2]) }))
    .filter(({ base, n }) => base && Number.isSafeInteger(n + 1) && compare(base, latest) > 0)
    .sort((a, b) => compare(a.base, b.base) || a.n - b.n);
}

/**
 * Next beta: counts up towards the next minor release, or the version a beta PR names when that is newer.
 * The first beta after a release starts the next round.
 */
export function nextBeta(tags, body) {
  const latest = tags.map(parse).filter(Boolean).sort(compare).at(-1) ?? [0, 0, 0];
  const last = openBetas(tags, latest).at(-1);
  const base = last?.base ?? [latest[0], latest[1] + 1, 0];
  const wish = suggested(body);
  if (wish && compare(wish, base) > 0) return `${wish.join('.')}-beta.1`;
  return `${base.join('.')}-beta.${(last?.n ?? 0) + 1}`;
}

/** The version the betas contained in a commit on main were leading up to, so the official release gets it. */
export function promoted(tags, contained) {
  const latest = tags.map(parse).filter(Boolean).sort(compare).at(-1) ?? [0, 0, 0];
  return openBetas(contained, latest).at(-1)?.base.join('.') ?? null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const list = (...args) =>
    execFileSync('git', ['tag', '--list', 'v*', ...args], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  const tags = list();
  if (process.argv[2] === 'beta') {
    process.stdout.write(nextBeta(tags, process.env.PR_BODY));
    process.exit();
  }
  const next = nextVersion(tags, process.env.PR_BODY);
  const beta = next.from === 'pr' ? null : promoted(tags, list('--merged', 'HEAD'));
  const { version, from } = beta ? { version: beta, from: 'beta' } : next;
  if (from === 'ignored-not-newer')
    console.error('The version in the PR is not newer than the latest release; using the next patch.');
  process.stdout.write(version);
}
