import { javascript } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { candidates, importChecks, importDefinition } from './importDefinition.ts';
import { definitionAt, SYMBOL_LIMIT } from './symbols.ts';

const path = 'src/view.ts';
const target = { source: './actions', name: 'run' };
const live = () => true;

describe('candidates', () => {
  it('normalizes relative paths and respects explicit extensions', () => {
    expect(candidates(path, '../lib/./actions.mjs')).toEqual(['lib/actions.mjs', 'lib/actions.mts']);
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
    expect(await importDefinition(path, target, read, live)).toMatchObject({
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
    ).toMatchObject({ path: file, name: 'run', from: content.indexOf('run') });
  });
  it.each([
    ['run', 'run'],
    ['start as run', 'start'],
  ])('selects the local binding for export { %s }', async (group, name) => {
    const content = `function ${name}() {}\nexport { other, ${group} };`;
    expect(await importDefinition(path, target, async () => content, live)).toMatchObject({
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

it('returns documentation and the method offset for a TypeScript source imported with .js', async () => {
  const content = 'export class Task {\n  /** Start this task. */\n  run() {}\n}';
  const found = await importDefinition(
    path,
    { source: './task.js', name: 'Task', member: 'run' },
    async (file) => (file === 'src/task.ts' ? content : undefined),
    live,
  );
  expect(found).toEqual({
    path: 'src/task.ts',
    name: 'run',
    from: content.indexOf('run'),
    to: content.indexOf('run') + 3,
    signature: 'run()',
    description: 'Start this task.',
    line: 3,
  });
});

it('checks imported methods once per file and limits automatic reads even for many targets', async () => {
  const read = vi.fn(async () => 'export class Task { run(){} }');
  const checks = importChecks(path, read);
  const task = { source: './task', name: 'Task', member: 'run' };
  expect(await checks.verify(task)).toBe(true);
  expect(await checks.verify({ ...task, member: 'missing' })).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
  expect(checks.touches(['src/task.ts'])).toBe(true);
  expect(checks.touches(['src/other.ts'])).toBe(false);
  for (let n = 0; n < 40; n++) await checks.verify({ ...task, source: `./task${n}` });
  expect(read).toHaveBeenCalledTimes(16);
});

it.each(['static run() {} run() {}', 'run() {} static run() {}'])(
  'selects by receiver with %s',
  async (methods) => {
    const content = `export class Task { ${methods} }`;
    const doc = `import {Task} from './actions'
Task.run()
new Task().run()
const t = new Task()
t.run()
function f(a:Task, b: typeof Task) { a.run(); b.run() }`;
    const state = EditorState.create({ doc, extensions: javascript({ typescript: true }) });
    for (const [call, signature] of [
      ['Task.run', 'static run()'],
      ['Task().run', 'run()'],
      ['t.run', 'run()'],
      ['a.run', 'run()'],
      ['b.run', 'static run()'],
    ] as const) {
      const imported = definitionAt(state, doc.indexOf(call) + call.length - 3)?.definition.imported;
      if (!imported) throw Error(call);
      const found = await importDefinition(path, imported, async () => content, live);
      expect(found?.signature, call).toBe(signature);
    }
  },
);

it.each(['() => {}', 'function () {}', 'class { run() {} }'])(
  'selects default for anonymous %s',
  async (expression) => {
    const content = `/** Start work. */\nexport default ${expression}`;
    const target = { source: './actions', name: 'default' };
    expect(await importDefinition(path, target, async () => content, live)).toMatchObject({
      from: content.indexOf('default'),
      name: 'default',
      description: 'Start work.',
      line: 2,
    });
    if (expression.startsWith('class'))
      expect(
        await importDefinition(path, { ...target, member: 'run' }, async () => content, live),
      ).toMatchObject({ name: 'run', from: content.indexOf('run') });
  },
);
