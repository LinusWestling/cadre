import { describe, expect, it } from 'vitest';
import {
  eolOf,
  isTextConflict,
  keptLines,
  lineRoles,
  parseConflicts,
  resolveBlock,
  shouldLoad,
  takeAll,
  takeBlock,
  toLf,
  withEol,
  withFileEols,
} from './conflict.ts';

const TEXT = [
  'a',
  '<<<<<<< HEAD',
  'ours 1',
  '=======',
  'theirs 1',
  '>>>>>>> feature',
  'b',
  '<<<<<<< HEAD',
  'ours 2',
  '||||||| merged common ancestors',
  'base 2',
  '=======',
  'theirs 2',
  'theirs 2b',
  '>>>>>>> feature',
  'c',
].join('\n');

describe('conflict markers', () => {
  it('parses plain and diff3 blocks with labels', () => {
    const b = parseConflicts(TEXT);
    expect(b).toHaveLength(2);
    expect(b[0]).toMatchObject({
      start: 1,
      end: 5,
      ours: ['ours 1'],
      theirs: ['theirs 1'],
      base: null,
      oursLabel: 'HEAD',
      theirsLabel: 'feature',
    });
    expect(b[1]).toMatchObject({ ours: ['ours 2'], base: ['base 2'], theirs: ['theirs 2', 'theirs 2b'] });
  });

  it('takes ours, theirs or both for one block and leaves the others', () => {
    expect(takeBlock(TEXT, 0, 'ours').split('\n').slice(0, 3)).toEqual(['a', 'ours 1', 'b']);
    expect(parseConflicts(takeBlock(TEXT, 0, 'theirs'))).toHaveLength(1);
    expect(takeBlock(TEXT, 1, 'both')).toContain('ours 2\ntheirs 2\ntheirs 2b\nc');
    expect(takeAll(TEXT, 'ours')).toBe(['a', 'ours 1', 'b', 'ours 2', 'c'].join('\n'));
  });

  it('names every line of a block, so each side can be coloured, and skips ordinary lines', () => {
    const roles = lineRoles(TEXT);
    const of = (line: number) => roles.get(line)?.role;
    expect([0, 6, 15].map(of)).toEqual([undefined, undefined, undefined]);
    expect([1, 2, 3, 4, 5].map(of)).toEqual(['open', 'ours', 'mid', 'theirs', 'close']);
    expect([7, 8, 9, 10, 11, 12, 13, 14].map(of)).toEqual([
      'open',
      'ours',
      'base-mark',
      'base',
      'mid',
      'theirs',
      'theirs',
      'close',
    ]);
    expect(roles.get(2)?.block).toBe(0);
    expect(roles.get(12)?.block).toBe(1);
    expect(lineRoles('plain\ntext').size).toBe(0);
  });

  it('resolves any block by index and moves to the conflict that follows, or the last one left', () => {
    const three = `${TEXT}\n<<<<<<< HEAD\nours 3\n=======\ntheirs 3\n>>>>>>> feature\nd`;
    // A middle block that is not the current one: the third block moves up into its place.
    const middle = resolveBlock(three, 1, 'theirs');
    expect(parseConflicts(middle.text)).toHaveLength(2);
    expect(middle.text).toContain('b\ntheirs 2\ntheirs 2b\nc');
    expect(middle.index).toBe(1);
    expect(middle.line).toBe((parseConflicts(middle.text)[1]?.start ?? -1) + 1);
    // The last block: the one before it becomes current.
    const last = resolveBlock(three, 2, 'ours');
    expect(last.index).toBe(1);
    expect(last.line).toBe(8);
    // The only block left: nothing to jump to.
    const only = resolveBlock('x\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> f\ny', 0, 'both');
    expect(only).toEqual({ text: 'x\na\nb\ny', index: 0, line: null });
  });

  it('ignores an unterminated block', () => {
    expect(parseConflicts('x\n<<<<<<< HEAD\nours\n=======\ntheirs')).toEqual([]);
  });

  it('finds the conflicts of a CRLF file, which the editor shows too', () => {
    const crlf = TEXT.replaceAll('\n', '\r\n');
    // Split on \n alone, every marker line ends with \r: no block was found, the Keep buttons in the editor
    // did nothing and "Mark resolved" was offered for a file full of markers.
    const blocks = parseConflicts(crlf);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ start: 1, end: 5, oursLabel: 'HEAD', theirsLabel: 'feature' });
    expect(lineRoles(crlf).get(4)).toEqual({ role: 'theirs', block: 0 });
    const kept = takeBlock(crlf, 0, 'ours');
    expect(kept.startsWith('a\r\nours 1\r\nb\r\n')).toBe(true);
    expect(parseConflicts(kept)).toHaveLength(1);
    expect(resolveBlock(crlf, 1, 'theirs').line).toBe(2);
  });

  it('edits in LF and writes the file back with the line endings it had', () => {
    const crlf = 'one\r\n<<<<<<< HEAD\r\nOURS\r\n=======\r\nTHEIRS\r\n>>>>>>> theirs\r\nthree\r\n';
    expect(eolOf(crlf)).toBe('\r\n');
    expect(eolOf('a\nb\r\n')).toBe('\n');
    expect(eolOf('no line break')).toBe('\n');
    const result = toLf(crlf);
    expect(result).not.toContain('\r');
    // What "Keep yours" then "Mark resolved" sends for a CRLF file, and for an LF one.
    expect(withEol(takeAll(result, 'ours'), eolOf(crlf))).toBe('one\r\nOURS\r\nthree\r\n');
    expect(withEol(takeAll(result, 'ours'), '\n')).toBe('one\nOURS\nthree\n');
    // Text pasted with its own line endings does not end up as \r\r\n.
    expect(withEol('a\r\nb\n', '\r\n')).toBe('a\r\nb\r\n');
    // The same through the resolver's own call: a file with one kind of line break gets it on every line.
    expect(withFileEols(takeAll(result, 'ours'), crlf)).toBe('one\r\nOURS\r\nthree\r\n');
    expect(withFileEols('one\nNEW\nthree\n', crlf)).toBe('one\r\nNEW\r\nthree\r\n');
    expect(withFileEols('a\nb', 'a\nX\nb')).toBe('a\nb');
  });

  it('keeps each line break of a file that mixes LF and CRLF', () => {
    // Starts with LF, has CRLF lines further down and inside the conflict: every line was written back with LF.
    const mixed =
      'one\ntwo\r\n<<<<<<< HEAD\nOURS a\r\nOURS b\n=======\nTHEIRS\r\n>>>>>>> theirs\nthree\r\nfour\nfive\r\n';
    const result = toLf(mixed);
    expect(withFileEols(takeAll(result, 'ours'), mixed)).toBe(
      'one\ntwo\r\nOURS a\r\nOURS b\nthree\r\nfour\nfive\r\n',
    );
    expect(withFileEols(takeAll(result, 'theirs'), mixed)).toBe(
      'one\ntwo\r\nTHEIRS\r\nthree\r\nfour\nfive\r\n',
    );
    expect(withFileEols(takeAll(result, 'both'), mixed)).toBe(
      'one\ntwo\r\nOURS a\r\nOURS b\nTHEIRS\r\nthree\r\nfour\nfive\r\n',
    );
    // The other way round: CRLF first, LF further down.
    expect(withFileEols('a\nb\nc\n', 'a\r\nb\nGONE\r\nc\r\n')).toBe('a\r\nb\nc\r\n');
    // A line typed or changed in the editor ends like the line before it; the lines around it keep theirs.
    const edited = takeAll(result, 'ours').replace('three', 'three!\nnew');
    expect(withFileEols(edited, mixed)).toBe('one\ntwo\r\nOURS a\r\nOURS b\nthree!\nnew\nfour\nfive\r\n');
    // The end of the file is the edit's: no line break is added or taken away.
    expect(withFileEols('one\ntwo', 'one\r\ntwo\n')).toBe('one\r\ntwo');
    expect(withFileEols('one\ntwo\nlast\n', 'one\r\nx\ntwo')).toBe('one\r\ntwo\r\nlast\r\n');
  });

  it('finds the lines of the file that are still in the result', () => {
    expect(keptLines(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([0, 1, 2]);
    expect(keptLines(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'])).toEqual([0, 2, 4]);
    expect(keptLines(['a', 'b', 'c'], ['new', 'a', 'B', 'c', 'more'])).toEqual([-1, 0, -1, 2, -1]);
    expect(keptLines(['m', 'a', 'b', 'n'], ['m', 'b', 'a', 'n']).filter((i) => i >= 0)).toHaveLength(3);
    expect(keptLines([], ['a'])).toEqual([-1]);
    expect(keptLines(['a'], [])).toEqual([]);
    // Nothing in common, and far more changed than is searched: no match, no stall.
    const big = (tag: string) => Array.from({ length: 3000 }, (_, i) => `${tag}${i}`);
    expect(keptLines(['top', ...big('p'), 'end'], ['top', ...big('q'), 'end'])).toEqual([
      0,
      ...new Array(3000).fill(-1),
      3001,
    ]);
  });
});

describe('what the resolver shows', () => {
  const merged = 'x\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> f\ny\n';
  const file = { path: 'a.ts', merged };

  it('loads a file once: the choices made survive a list reload and a return to the tab', () => {
    expect(shouldLoad(null, file, '')).toBe(true);
    const kept = takeBlock(merged, 0, 'ours');
    // Same file, same text on disk (the effect runs again when the tab is shown again): keep the result.
    expect(shouldLoad(file, { ...file }, kept)).toBe(false);
    expect(shouldLoad(file, { ...file }, merged)).toBe(false);
    // Another file is always loaded.
    expect(shouldLoad(file, { path: 'b.ts', merged }, kept)).toBe(true);
  });

  it('follows the file on disk while nothing was chosen, and never overwrites choices', () => {
    const onDisk = { path: 'a.ts', merged: 'x\nfixed by an agent\ny\n' };
    expect(shouldLoad(file, onDisk, merged)).toBe(true);
    expect(shouldLoad(file, onDisk, takeBlock(merged, 0, 'ours'))).toBe(false);
    // A CRLF file is held in LF: untouched still counts as untouched.
    const crlf = { path: 'a.ts', merged: merged.replaceAll('\n', '\r\n') };
    expect(shouldLoad(crlf, onDisk, toLf(crlf.merged))).toBe(true);
  });

  it('edits text conflicts only: other kinds and binary files are settled by picking a file', () => {
    expect(isTextConflict({ kind: 'both-modified' })).toBe(true);
    expect(isTextConflict({ kind: 'both-added' })).toBe(true);
    expect(isTextConflict({ kind: 'both-modified', binary: true })).toBe(false);
    expect(isTextConflict({ kind: 'deleted-by-them' })).toBe(false);
    expect(isTextConflict({ kind: 'added-by-us' })).toBe(false);
  });
});
