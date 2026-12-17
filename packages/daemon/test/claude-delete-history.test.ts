import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deleteClaudeHistory } from '../src/modules/agents/claude-native/deleteHistory.ts';
import { tempDir } from './support/tmp.ts';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const line = (sessionId: string, hash?: string) =>
  JSON.stringify({
    display: `asked in ${sessionId}`,
    sessionId,
    pastedContents: hash ? { 1: { contentHash: hash } } : {},
  });

async function claudeHome() {
  const root = await tempDir();
  const put = async (rel: string, text = 'x') => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  };
  for (const id of [A, B]) {
    await put(`projects/-repo/${id}.jsonl`);
    await put(`projects/-repo/${id}/subagents/agent-1.jsonl`);
    await put(`file-history/${id}/v1`);
  }
  await put('projects/-repo/memory/MEMORY.md');
  await put('settings.json');
  for (const h of ['aa11', 'cc33']) await put(`paste-cache/${h}.txt`);
  await put(
    'history.jsonl',
    `${[line(A, 'aa11'), 'not json', line(B, 'cc33'), line(A, 'cc33')].join('\n')}\n`,
  );
  const files = async () =>
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => path.relative(root, path.join(f.parentPath, f.name)))
      .sort();
  return { root, files };
}

describe('deleteClaudeHistory', () => {
  it('takes one conversation out and leaves everything else as it was', async () => {
    const { root, files } = await claudeHome();
    expect(await deleteClaudeHistory([A], [], root)).toEqual([]);
    expect(await files()).toEqual([
      `file-history/${B}/v1`,
      'history.jsonl',
      'paste-cache/cc33.txt',
      `projects/-repo/${B}.jsonl`,
      `projects/-repo/${B}/subagents/agent-1.jsonl`,
      'projects/-repo/memory/MEMORY.md',
      'settings.json',
    ]);
    expect(await readFile(path.join(root, 'history.jsonl'), 'utf8')).toBe(`not json\n${line(B, 'cc33')}\n`);
    expect(await readdir(root)).not.toContain('history.jsonl.lock');
  });

  it('ignores anything that is not a conversation id', async () => {
    const { root, files } = await claudeHome();
    const before = await files();
    expect(await deleteClaudeHistory(['', '..', 'memory', '-repo', 'agent-1'], [], root)).toEqual([]);
    expect(await files()).toEqual(before);
  });

  it('says so when the prompt history is in use or not a plain file', async () => {
    const busy = await claudeHome();
    await mkdir(path.join(busy.root, 'history.jsonl.lock'));
    expect(await deleteClaudeHistory([A], [], busy.root)).toEqual([A]);
    expect(await readFile(path.join(busy.root, 'history.jsonl'), 'utf8')).toContain(A);
    expect(await readdir(busy.root)).toContain('history.jsonl.lock');

    const root = await tempDir();
    await writeFile(path.join(root, 'real.jsonl'), line(A));
    await symlink(path.join(root, 'real.jsonl'), path.join(root, 'history.jsonl'));
    expect(await deleteClaudeHistory([A], [], root)).toEqual([A]);
    expect(await readFile(path.join(root, 'real.jsonl'), 'utf8')).toBe(line(A));
  });

  it('takes only a sub-agent out of a conversation that stays', async () => {
    const { root, files } = await claudeHome();
    await writeFile(path.join(root, `projects/-repo/${A}/subagents/agent-1.meta.json`), '{}');
    await writeFile(path.join(root, `projects/-repo/${A}/subagents/agent-12.jsonl`), 'x');
    const before = await files();
    expect(await deleteClaudeHistory([], ['1', '../1'], root)).toEqual([]);
    expect(await files()).toEqual(before.filter((f) => !/agent-1\.(?:jsonl|meta\.json)$/.test(f)));
  });

  it('tells a folder it cannot read from one that is not there', async () => {
    const root = await tempDir();
    expect(await deleteClaudeHistory([A], ['1'], root)).toEqual([]);
    // Links to itself: listing it fails, also for root and on any system with links.
    await symlink(path.join(root, 'projects'), path.join(root, 'projects'));
    expect(await deleteClaudeHistory([A], ['1'], root)).toEqual([A, '1']);
  });
});
