import { describe, expect, it } from 'vitest';
import { lineRoles, parseConflicts, resolveBlock, takeAll, takeBlock } from './conflict.ts';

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
});
