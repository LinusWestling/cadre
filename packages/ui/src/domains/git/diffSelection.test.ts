import { describe, expect, it } from 'vitest';
import { type DiffRow, diffSelection } from './diffSelection.ts';

const ctx = (no: number, text: string): DiffRow => ({ no, kind: 'context', text });
const add = (no: number, text: string): DiffRow => ({ no, kind: 'add', text });
const del = (no: number, text: string): DiffRow => ({ no, kind: 'del', text });

describe('diffSelection (unified view)', () => {
  it('is nothing without a code line', () => {
    expect(diffSelection([])).toBeNull();
  });

  it('numbers kept and added lines in the new file', () => {
    expect(diffSelection([ctx(10, 'a();'), add(11, 'b();'), add(12, 'c();')])).toEqual({
      text: 'a();\nb();\nc();',
      lines: { from: 10, to: 12 },
    });
  });

  it('takes part of one line', () => {
    expect(diffSelection([add(4, 'needle')])).toEqual({ text: 'needle', lines: { from: 4, to: 4 } });
  });

  it('numbers removed lines in the old file and says so', () => {
    expect(diffSelection([del(7, 'x();'), del(8, 'y();')])).toEqual({
      text: 'x();\ny();',
      lines: { from: 7, to: 8, old: true },
    });
  });

  it('gives removed lines marked together with others as a diff, numbered by the lines that remain', () => {
    expect(diffSelection([ctx(3, 'keep'), del(4, 'old'), add(4, 'new'), ctx(5, 'end')])).toEqual({
      text: 'keep\nold\nnew\nend',
      lines: { from: 3, to: 5 },
      diff: ' keep\n-old\n+new\n end',
    });
  });

  it('writes the diff in whole lines when the selection starts or ends inside one', () => {
    const rows: DiffRow[] = [
      { ...del(4, 'old();'), line: 'const a = old();' },
      { ...add(4, 'const a = ne'), line: 'const a = new();' },
    ];
    expect(diffSelection(rows)).toEqual({
      text: 'old();\nconst a = ne',
      lines: { from: 4, to: 4 },
      diff: '-const a = old();\n+const a = new();',
    });
  });

  it('keeps an empty line inside the selection', () => {
    expect(diffSelection([ctx(1, 'a'), ctx(2, ''), ctx(3, 'b')])?.text).toBe('a\n\nb');
  });
});

describe('diffSelection (split view)', () => {
  const left = (r: DiffRow): DiffRow => ({ ...r, side: 'old' });
  const right = (r: DiffRow): DiffRow => ({ ...r, side: 'new' });

  it('takes the new column when the selection starts and ends there', () => {
    // DOM order runs left, right, left, right: the old cells in between are not what was marked.
    const rows = [right(add(4, 'new one')), left(del(5, 'old two')), right(add(5, 'new two'))];
    expect(diffSelection(rows)).toEqual({ text: 'new one\nnew two', lines: { from: 4, to: 5 } });
  });

  it('takes the old column when the selection starts and ends there', () => {
    const rows = [left(del(4, 'old one')), right(add(4, 'new one')), left(del(5, 'old two'))];
    expect(diffSelection(rows)).toEqual({
      text: 'old one\nold two',
      lines: { from: 4, to: 5, old: true },
    });
  });

  it('takes the old column when the selection ends at the very start of the next old row', () => {
    // Dragged from "old one" down to offset 0 of "old two": nothing of that row is marked, so it is not among
    // the rows and the last row read is the new cell beside the first. The selection's own ends say "old".
    const rows = [left(del(4, 'old one')), right(add(4, 'new one'))];
    expect(diffSelection(rows, { start: 'old', end: 'old' })).toEqual({
      text: 'old one',
      lines: { from: 4, to: 4, old: true },
    });
    // The same on the other side: it starts at the very end of a new row, whose marked part is empty.
    expect(
      diffSelection([left(del(5, 'old two')), right(add(5, 'new two'))], { start: 'new', end: 'new' }),
    ).toEqual({ text: 'new two', lines: { from: 5, to: 5 } });
  });

  it('goes by the rows when an end of the selection is outside every row', () => {
    const rows = [left(del(4, 'old one')), right(add(4, 'new one')), left(del(5, 'old two'))];
    expect(diffSelection(rows, { start: undefined, end: 'old' })?.lines).toEqual({
      from: 4,
      to: 5,
      old: true,
    });
    expect(diffSelection(rows, { start: 'old', end: 'new' })?.text).toBe('new one');
  });

  it('takes the new column when the selection crosses over', () => {
    const rows = [left(ctx(8, 'same')), right(ctx(9, 'same')), left(del(9, 'old')), right(add(10, 'new'))];
    expect(diffSelection(rows)).toEqual({ text: 'same\nnew', lines: { from: 9, to: 10 } });
  });
});
