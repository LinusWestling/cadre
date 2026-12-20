import { describe, expect, it, vi } from 'vitest';
import { SYMBOL_LIMIT } from '../../domains/git/symbols.ts';
import { candidates, importDefinition } from './importDefinition.ts';

const path = 'src/view.ts';
const target = { source: './actions', name: 'run' };
const live = () => true;

describe('candidates', () => {
  it('normalizes relative paths and respects explicit extensions', () => {
    expect(candidates(path, '../lib/./actions.mjs')).toEqual(['lib/actions.mjs']);
  });
  it.each([
    'lib',
    '/lib',
    '../../outside',
    '../.git/config',
    './node_modules/lib',
    './a\\b',
    './lib?raw',
    './'.padEnd(513, 'a'),
  ])('rejects %s', (source) => {
    expect(candidates(path, source)).toEqual([]);
  });
});

describe('importDefinition', () => {
  it('tries missing files in order and returns the direct named export offset', async () => {
    const content = '// Start\nexport function run() {}';
    const read = vi.fn(async (file: string) => (file === 'src/actions.tsx' ? content : undefined));
    expect(await importDefinition(path, target, read, live)).toEqual({
      path: 'src/actions.tsx',
      name: 'run',
      from: content.indexOf('run'),
    });
    expect(read.mock.calls.flat()).toEqual(['src/actions.ts', 'src/actions.tsx']);
  });

  it.each([
    'function run() {}',
    'export default function run() {}',
    "export { run } from './other'",
    'export const run = 1'.padEnd(SYMBOL_LIMIT + 1),
  ])('stops at the first existing file without a usable export (%#)', async (content) => {
    const read = vi.fn(async () => content);
    expect(await importDefinition(path, target, read, live)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('skips reads for self imports and already cancelled requests', async () => {
    const read = vi.fn(async () => undefined);
    await importDefinition(path, { ...target, source: './view.ts' }, read, live);
    await importDefinition(path, target, read, () => false);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([undefined, 'export function run() {}'])(
    'abandons results and further reads when cancelled during a read (%#)',
    async (content) => {
      let active = true;
      const read = vi.fn(async () => {
        active = false;
        return content;
      });
      expect(await importDefinition(path, target, read, () => active)).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
});

describe('local named exports', () => {
  it.each(['jsx', 'tsx'])('finds an index.%s file', async (ext) => {
    const file = `src/actions/index.${ext}`;
    const content = 'export function run(){return <Button/>}';
    expect(
      await importDefinition(path, target, async (p) => (p === file ? content : undefined), live),
    ).toEqual({ path: file, name: 'run', from: content.indexOf('run') });
  });
  it.each([
    ['run', 'run'],
    ['start as run', 'start'],
  ])('selects the local binding for export { %s }', async (group, name) => {
    const content = `function ${name}() {}\nexport { other, ${group} };`;
    expect(await importDefinition(path, target, async () => content, live)).toEqual({
      path: 'src/actions.ts',
      name,
      from: content.indexOf(name),
    });
  });
  it.each(['export {run as other}', 'export {run as default}', "export {run} from './next'"])(
    'ignores %s',
    async (group) => {
      expect(
        await importDefinition(path, target, async () => `function run() {}\n${group}`, live),
      ).toBeUndefined();
    },
  );
});
