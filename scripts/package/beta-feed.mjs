// Turns the update files of one beta build into the beta's feed (D140). Run by release.yml:
//   RELEASES=<json: [{ tag_name, body }]> node scripts/package/beta-feed.mjs <dir> <owner/repo> <tag>
// The feed is one fixed release that always describes the newest beta. Its files stay in that beta's own
// release, so the addresses become absolute. The notes of the recent betas go along: the app shows those that
// are new to it.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const TAG = /^v\d+\.\d+\.\d+-beta\.\d+$/;
export const FEEDS = ['beta.yml', 'beta-mac.yml', 'beta-linux.yml'];

/** @param {string} yml @param {string} repo @param {string} tag @param {{ tag_name: string, body?: string | null }[]} releases */
export function feed(yml, repo, tag, releases) {
  if (!TAG.test(tag)) throw new Error(`Not a beta: ${tag}`);
  const version = tag.slice(1);
  if (!new RegExp(`^version: ${version.replaceAll('.', '\\.')}$`, 'm').test(yml))
    throw new Error(`The update file is not for ${version}`);
  const from = `https://github.com/${repo}/releases/download/${tag}/`;
  let files = 0;
  const absolute = yml.replace(/^(\s*-?\s*(?:url|path): )(['"]?)([\w.-]+)\2$/gm, (_all, key, _q, name) => {
    files++;
    return `${key}${from}${name}`;
  });
  if (files < 2) throw new Error('The update file names no installer');
  const notes = releases
    .filter((r) => TAG.test(r.tag_name))
    .map((r) => ({ version: r.tag_name.slice(1), note: r.body ?? '' }));
  // JSON is YAML.
  return `${absolute.trimEnd()}\nreleaseNotes: ${JSON.stringify(notes)}\n`;
}

if (import.meta.main) {
  const [dir = '', repo = '', tag = ''] = process.argv.slice(2);
  const missing = FEEDS.filter((name) => !readdirSync(dir).includes(name));
  if (missing.length) throw new Error(`Missing ${missing.join(', ')}`);
  const releases = JSON.parse(process.env.RELEASES ?? '[]');
  for (const name of FEEDS) {
    const file = path.join(dir, name);
    writeFileSync(file, feed(readFileSync(file, 'utf8'), repo, tag, releases));
  }
}
