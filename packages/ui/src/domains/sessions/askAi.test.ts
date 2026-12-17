import { describe, expect, it } from 'vitest';
import {
  askTarget,
  askTitle,
  buildAskPrompt,
  conflictPrompt,
  gitFailurePrompt,
  lineLabel,
  linesOfRange,
  quotePreview,
  SELECTION_MAX,
} from './askAi.ts';

describe('quotePreview', () => {
  it('puts the marked text on one line', () => {
    expect(quotePreview('  const a = 1;\n\n\tconst b = 2;  ')).toBe('const a = 1; const b = 2;');
  });
  it('cuts a long selection with an ellipsis', () => {
    const q = quotePreview('x'.repeat(500), 40);
    expect(q).toHaveLength(40);
    expect(q.endsWith('…')).toBe(true);
  });
});

describe('askTitle', () => {
  it('is the first line of the question', () => {
    expect(askTitle('\n  Why is this   async?\nIt looks sync to me.')).toBe('Why is this async?');
  });
  it('stays short', () => {
    const t = askTitle('word '.repeat(60));
    expect(t.length).toBeLessThanOrEqual(60);
    expect(t.endsWith('…')).toBe(true);
  });
});

describe('lineLabel', () => {
  it('names one line or a range', () => {
    expect(lineLabel({ from: 7, to: 7 })).toBe('line 7');
    expect(lineLabel({ from: 7, to: 12 })).toBe('lines 7–12');
  });
});

describe('linesOfRange', () => {
  const src = 'one\ntwo\nthree\nfour\n';
  it('finds the lines a character range touches', () => {
    expect(linesOfRange(src, 0, 3)).toEqual({ from: 1, to: 1 });
    expect(linesOfRange(src, 5, 10)).toEqual({ from: 2, to: 3 });
    expect(linesOfRange(src, 14, 18)).toEqual({ from: 4, to: 4 });
  });
  it('stops on the line before when the range ends right after a line break', () => {
    expect(linesOfRange(src, 0, 4)).toEqual({ from: 1, to: 1 });
    expect(linesOfRange(src, 4, 14)).toEqual({ from: 2, to: 3 });
  });
  it('starts on the next line when the range begins at its first character', () => {
    expect(linesOfRange(src, 4, 7)).toEqual({ from: 2, to: 2 });
  });
});

describe('buildAskPrompt', () => {
  it('has the file, the lines, the marked text in a fence and the question', () => {
    const p = buildAskPrompt(
      { path: 'src/app.ts' },
      { text: 'const a = 1;\nconst b = 2;\n', lines: { from: 3, to: 4 } },
      '  Why two constants?  ',
    );
    expect(p).toBe(
      [
        'File: src/app.ts (lines 3–4)',
        '',
        'Selected text:',
        '```',
        'const a = 1;',
        'const b = 2;',
        '```',
        '',
        'Why two constants?',
      ].join('\n'),
    );
  });

  it('leaves the lines out when the view does not know them', () => {
    const p = buildAskPrompt({ path: 'README.md' }, { text: 'Install it' }, 'How?');
    expect(p.split('\n')[0]).toBe('File: README.md');
  });

  it('says which version the text is from', () => {
    const p = buildAskPrompt(
      { path: 'a.ts', version: 'as of commit 1a2b3c4' },
      { text: 'x', lines: { from: 9, to: 9 } },
      'What is x?',
    );
    expect(p.split('\n')[0]).toBe('File: a.ts (line 9, as of commit 1a2b3c4)');
  });

  it('says when the lines are from the version before the change', () => {
    const p = buildAskPrompt(
      { path: 'a.ts' },
      { text: 'gone();', lines: { from: 5, to: 5, old: true } },
      'Why removed?',
    );
    expect(p).toContain('File: a.ts (line 5 before the change)');
    expect(p).toContain('Selected text (from the version before the change):');
  });

  it('sends mixed removed and kept lines as a diff', () => {
    const p = buildAskPrompt(
      { path: 'a.ts' },
      { text: 'old();\nnew();', diff: '-old();\n+new();', lines: { from: 5, to: 5 } },
      'Why?',
    );
    expect(p).toContain('Selected lines of the diff:\n```diff\n-old();\n+new();\n```');
    expect(p).not.toContain('old();\nnew();');
  });

  it('uses a fence the marked text cannot close', () => {
    const p = buildAskPrompt({ path: 'doc.md' }, { text: '```js\ncode\n```' }, 'What is this?');
    expect(p).toContain('````\n```js\ncode\n```\n````');
  });

  it('sends only the beginning of a very long selection and says so', () => {
    const p = buildAskPrompt({ path: 'big.txt' }, { text: 'y'.repeat(SELECTION_MAX + 50) }, 'Summarize');
    expect(p).toContain('(The selection is longer; this is its beginning.)');
    expect(p.length).toBeLessThan(SELECTION_MAX + 300);
    expect(p.endsWith('Summarize')).toBe(true);
  });
});

describe('askTarget', () => {
  const repo = { id: 'r1', path: '/code/app', isWorktree: false, mainPath: '/code/app' };
  const open = [{ id: 'r1', path: '/code/app' }];

  it('starts in the open repository, in its folder', () => {
    expect(askTarget(repo, open)).toEqual({ repoId: 'r1', worktree: 'main', prefix: '' });
  });

  it('starts in the linked worktree the view shows, under its repository', () => {
    const wt = { id: 'w1', path: '/code/app.wt/fix', isWorktree: true, mainPath: '/code/app' };
    expect(askTarget(wt, open)).toEqual({
      repoId: 'r1',
      worktree: { path: '/code/app.wt/fix' },
      prefix: '',
    });
  });

  it('keeps a worktree that is itself an open workspace', () => {
    const wt = { id: 'w1', path: '/code/app.wt/fix', isWorktree: true, mainPath: '/code/app' };
    expect(askTarget(wt, [...open, { id: 'w1', path: '/code/app.wt/fix' }])).toEqual({
      repoId: 'w1',
      worktree: 'main',
      prefix: '',
    });
  });

  it('starts in the folder workspace for a repository inside it, with paths from the folder', () => {
    const child = {
      id: 'c1',
      path: '/work/mono/apps/web',
      isWorktree: false,
      mainPath: '/work/mono/apps/web',
    };
    const repos = [
      { id: 'f0', path: '/work', kind: 'folder' as const },
      { id: 'f1', path: '/work/mono', kind: 'folder' as const },
      { id: 'x', path: '/work/mono/apps', kind: 'repo' as const },
    ];
    expect(askTarget(child, repos)).toEqual({ repoId: 'f1', worktree: 'main', prefix: 'apps/web/' });
  });

  it('does not take a folder that only shares a name prefix', () => {
    const child = { id: 'c1', path: '/work/mono-2/web', isWorktree: false, mainPath: '/work/mono-2/web' };
    expect(askTarget(child, [{ id: 'f1', path: '/work/mono', kind: 'folder' as const }])).toEqual({
      repoId: 'c1',
      worktree: 'main',
      prefix: '',
    });
  });

  it('reads Windows paths too', () => {
    const child = { id: 'c1', path: 'C:\\work\\web', isWorktree: false, mainPath: 'C:\\work\\web' };
    expect(askTarget(child, [{ id: 'f1', path: 'C:\\work', kind: 'folder' as const }])).toEqual({
      repoId: 'f1',
      worktree: 'main',
      prefix: 'web/',
    });
  });

  it('falls back to the repository itself when no open workspace owns it', () => {
    const wt = { id: 'w1', path: '/code/app.wt/fix', isWorktree: true, mainPath: '/code/app' };
    expect(askTarget(wt, [])).toEqual({ repoId: 'w1', worktree: 'main', prefix: '' });
  });
});

describe('conflictPrompt', () => {
  it('names both sides and every conflicted file', () => {
    const p = conflictPrompt({ theirs: 'feat/a', into: 'main', files: ['src/a.ts', 'b.md'] });
    expect(p).toContain('merging feat/a into main and 2 files have conflicts:\n- src/a.ts\n- b.md\n');
    expect(p).not.toContain('The repository is in');
  });
  it('gives paths from the folder the session works in', () => {
    const p = conflictPrompt({ theirs: 'x', into: 'main', files: ['a.ts'] }, 'apps/web/');
    expect(p).toContain('1 file has conflicts:\n- apps/web/a.ts');
    expect(p).toContain('The repository is in `apps/web/`.');
  });
});

describe('gitFailurePrompt', () => {
  it('quotes the command and its output in a fence the output cannot close', () => {
    expect(gitFailurePrompt('git push', 'rejected ```')).toContain('````\n$ git push\nrejected ```\n````');
  });
});
