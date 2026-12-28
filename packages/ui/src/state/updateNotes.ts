import type { UpdateReleaseNotes } from '@aieditor/shared';

export interface ReleaseNoteItem {
  text: string;
  pr?: { number: string; url: string };
}

export interface ReleaseNoteGroup {
  version: string;
  items: ReleaseNoteItem[];
}

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code: string) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity;
    const value = Number.parseInt(
      code.slice(code[1]?.toLowerCase() === 'x' ? 2 : 1),
      code[1]?.toLowerCase() === 'x' ? 16 : 10,
    );
    // Above U+10FFFF String.fromCodePoint throws; an invalid entity stays as written.
    return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
  });
}

function plainText(note: string): string[] {
  return decodeEntities(
    note
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<\/(?:div|h[1-6]|li|p)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  ).split(/\r?\n/);
}

function cleanInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function repositoryUrl(releasesUrl: string | undefined): string | undefined {
  if (!releasesUrl?.startsWith('https://')) return undefined;
  return releasesUrl.replace(/\/releases(?:\/.*)?$/, '').replace(/\/$/, '');
}

function parseItem(line: string, repo: string | undefined): ReleaseNoteItem | null {
  const source = line.trim();
  if (
    /^#{0,6}\s*(?:\*\*)?What(?:'|’)s Changed(?:\*\*)?:?\s*#*$/i.test(source) ||
    /^(?:[-*+]\s+)?(?:\*\*)?Full Changelog(?:\*\*)?\s*:/i.test(source)
  )
    return null;

  let text = source.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
  let pr: ReleaseNoteItem['pr'];
  const suffix =
    /\s+by\s+@[\w-]+\s+in\s+(?:\[#(\d+)\]\((https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/pull\/\d+)\)|#(\d+)|(https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/pull\/(\d+)))\s*\.?$/i.exec(
      text,
    );
  if (suffix) {
    const number = suffix[1] ?? suffix[3] ?? suffix[5];
    const url = suffix[2] ?? suffix[4] ?? (repo ? `${repo}/pull/${number}` : undefined);
    if (number && url) pr = { number, url };
    text = text.slice(0, suffix.index);
  }
  const cleaned = cleanInline(text).replace(/[.,;:]$/, '');
  return cleaned ? { text: cleaned, ...(pr ? { pr } : {}) } : null;
}

export function parseUpdateNotes(
  releases: UpdateReleaseNotes[] | undefined,
  releasesUrl?: string,
): ReleaseNoteGroup[] {
  const repo = repositoryUrl(releasesUrl);
  return (releases ?? [])
    .map((release) => ({
      version: release.version,
      items: plainText(release.note).flatMap((line) => {
        const item = parseItem(line, repo);
        return item ? [item] : [];
      }),
    }))
    .filter((release) => release.items.length > 0)
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
}

export function updateCompareUrl(
  releasesUrl: string | undefined,
  installed: string | undefined,
  updated: string | undefined,
): string | undefined {
  const repo = repositoryUrl(releasesUrl);
  if (!repo || !installed || !updated) return undefined;
  const tag = (version: string) => (version.startsWith('v') ? version : `v${version}`);
  return `${repo}/compare/${tag(installed)}...${tag(updated)}`;
}

export function updateSummary(
  notes: UpdateReleaseNotes[] | undefined,
  installed: string | undefined,
): string {
  const count = new Set(notes?.map(({ version }) => version.replace(/^v/, ''))).size;
  const summary = count > 1 ? `Includes ${count} updates` : 'Downloaded in the background';
  return installed ? `${summary} · you’re on ${installed}` : summary;
}
