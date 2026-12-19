import type { SkillInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  applySkill,
  backspaceToken,
  insertSlash,
  skillInsert,
  skillNames,
  skillTokens,
  slashMatches,
  slashQuery,
  slashTrigger,
  splitTokens,
  TASK_COMMAND,
  TASK_DETAILS,
  taskSuggestions,
  withTaskDetails,
} from './slash.ts';

const sk = (name: string, o: Partial<SkillInfo> = {}): SkillInfo => ({
  name,
  description: '',
  scope: 'user',
  path: `/s/${name}`,
  linkedInto: ['claude', 'codex', 'gemini', 'kimi'],
  claude: 'linked',
  ...o,
});

describe('the / menu', () => {
  it('opens only while the box is a single /word', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/Rel')).toBe('rel');
    expect(slashQuery('/cloudflare:wr')).toBe('cloudflare:wr');
    expect(slashQuery('/release now')).toBeNull();
    expect(slashQuery('fix /this')).toBeNull();
  });

  it('lists what reaches the agent, name matches first, then descriptions', () => {
    const list = [
      sk('notes', { description: 'Write release notes' }),
      sk('release', {}),
      sk('shot', { source: 'claude', linkedInto: ['claude'] }),
      sk('wrangler', { source: 'plugin', plugin: 'cloudflare', linkedInto: ['claude'] }),
    ];
    expect(slashMatches(list, 'claude', 'rel').map((s) => s.name)).toEqual(['release', 'notes']);
    expect(slashMatches(list, 'codex', '').map((s) => s.name)).toEqual(['notes', 'release']);
    expect(slashMatches(list, 'claude', 'cloudflare:').map((s) => s.name)).toEqual(['wrangler']);
  });

  it('Claude gets a slash command, other agents are asked to use the skill', () => {
    expect(skillInsert(sk('release'), 'claude')).toBe('/release ');
    expect(skillInsert(sk('wrangler', { source: 'plugin', plugin: 'cloudflare' }), 'claude')).toBe(
      '/cloudflare:wrangler ',
    );
    expect(skillInsert(sk('release'), 'codex')).toBe('Use the release skill: ');
  });

  it('opens on a /word at the caret, at the start or after whitespace', () => {
    expect(slashTrigger('/')).toEqual({ start: 0, query: '' });
    expect(slashTrigger('fix this /Rel')).toEqual({ start: 9, query: 'rel' });
    expect(slashTrigger('line one\n/de')).toEqual({ start: 9, query: 'de' });
    // caret in the middle of the text: only the word ending at the caret counts
    expect(slashTrigger('/del and more', 4)).toEqual({ start: 0, query: 'del' });
    expect(slashTrigger('a /del', 2)).toBeNull();
    // not a /word: paths, a slash inside a word, a caret mid-word, a finished word
    expect(slashTrigger('src/app')).toBeNull();
    expect(slashTrigger('and/or')).toBeNull();
    expect(slashTrigger('/delegate', 4)).toBeNull();
    expect(slashTrigger('/delegate ')).toBeNull();
    expect(slashTrigger('see /usr/bin')).toBeNull();
  });

  it('the Skills button puts a / at the caret and keeps the text', () => {
    expect(insertSlash('', 0)).toEqual({ text: '/', caret: 1 });
    expect(insertSlash('fix the bug', 11)).toEqual({ text: 'fix the bug /', caret: 13 });
    expect(insertSlash('fix the bug', 0)).toEqual({ text: '/ fix the bug', caret: 1 });
    expect(insertSlash('fix the bug', 4)).toEqual({ text: 'fix / the bug', caret: 5 });
    expect(insertSlash('fix the bug', 3)).toEqual({ text: 'fix / the bug', caret: 5 });
    // a selection is replaced
    expect(insertSlash('fix the bug', 4, 7)).toEqual({ text: 'fix / bug', caret: 5 });
    // already typing a /word: nothing changes
    expect(insertSlash('note /de', 8)).toEqual({ text: 'note /de', caret: 8 });
    // every result opens the menu at the new caret
    for (const [t, a, b] of [
      ['', 0, 0],
      ['fix the bug', 11, 11],
      ['fix the bug', 0, 0],
      ['fix the bug', 3, 3],
      ['fix the bug', 4, 7],
    ] as const) {
      const e = insertSlash(t, a, b);
      expect(slashTrigger(e.text, e.caret)).not.toBeNull();
    }
  });

  it('picking a skill replaces only the /word', () => {
    expect(applySkill('/del', { start: 0, query: 'del' }, 4, '/delegate ')).toEqual({
      text: '/delegate ',
      caret: 10,
    });
    expect(applySkill('please /de the rest', { start: 7, query: 'de' }, 10, '/delegate ')).toEqual({
      text: 'please /delegate the rest',
      caret: 17,
    });
    expect(applySkill('/ fix the bug', { start: 0, query: '' }, 1, '/delegate ')).toEqual({
      text: '/delegate fix the bug',
      caret: 10,
    });
  });

  it('advances the caret past an existing space when accepting a complete skill', () => {
    const text = '/delegate fix it';
    expect(applySkill(text, { start: 0, query: 'delegate' }, 9, '/delegate ')).toEqual({
      text,
      caret: 10,
    });
  });

  it('falls back to the opening reference when the skill list is unavailable', () => {
    expect(skillTokens('/delegate split this')).toEqual([{ start: 0, end: 9, name: 'delegate' }]);
    expect(skillTokens(' /cloudflare:wrangler deploy')).toEqual([
      { start: 1, end: 21, name: 'cloudflare:wrangler' },
    ]);
    expect(skillTokens('Use the release skill: ship it')).toEqual([{ start: 0, end: 22, name: 'release' }]);
    expect(skillTokens('look in /usr/bin and src/app')).toEqual([]);
    expect(skillTokens('then /review it')).toEqual([]);
    expect(skillTokens('/delegate:')).toEqual([]);
  });

  it('highlights only known references when the skill list is available', () => {
    const known = skillNames([sk('review')], 'claude');
    expect(skillTokens('/tmp', known)).toEqual([]);
    expect(skillTokens('/rev', known)).toEqual([]);
    expect(skillTokens('/review', new Set())).toEqual([]);
    expect(skillTokens('then /review it', known)).toEqual([{ start: 5, end: 12, name: 'review' }]);
    expect(skillTokens('/delegate and /Review', known).map((t) => t.name)).toEqual(['Review']);
    expect(skillTokens('/Review and Use the review skill:', known).map((t) => t.name)).toEqual([
      'Review',
      'review',
    ]);
  });

  it('knows the names a token can carry for this agent', () => {
    const list = [
      sk('Release'),
      sk('wrangler', { source: 'plugin', plugin: 'cloudflare', linkedInto: ['claude'] }),
    ];
    expect([...skillNames(list, 'claude')].sort()).toEqual(['cloudflare:wrangler', 'release', 'wrangler']);
    expect([...skillNames(list, 'codex')]).toEqual(['release']);
  });

  it('splits text around tokens and backspace removes a whole token', () => {
    const text = '/delegate fix it';
    const known = skillNames([sk('delegate')], 'claude');
    const tokens = skillTokens(text, known);
    expect(splitTokens(text, tokens)).toEqual([
      { text: '/delegate', token: true },
      { text: ' fix it', token: false },
    ]);
    expect(backspaceToken(text, 9, known)).toEqual({ text: ' fix it', caret: 0 });
    expect(backspaceToken(text, 10, known)).toBeNull();
    expect(backspaceToken(text, 4, known)).toBeNull();
    expect(backspaceToken('/tmp', 4, known)).toBeNull();
    expect(backspaceToken('/del', 4, known)).toBeNull();
  });
});

it('inserts the built-in /task for any provider', () => {
  expect(slashMatches([TASK_COMMAND], 'codex', 'tas')).toEqual([TASK_COMMAND]);
  expect(skillInsert(TASK_COMMAND, 'codex')).toBe('/task ');
});

it('adds a local task action only beside the enabled built-in and keeps the message intact', () => {
  const other = sk('task', { source: 'plugin', plugin: 'tools' });
  const matches = slashMatches([TASK_COMMAND, other], 'codex', 'ta');
  expect(withTaskDetails(matches, true)).toEqual([TASK_COMMAND, TASK_DETAILS, other]);
  expect(withTaskDetails(matches, false)).toEqual(matches);
  expect(withTaskDetails([other], true)).toEqual([other]);
  const trigger = { start: 5, query: 'ta' };
  expect(applySkill('Keep /ta', trigger, 8, '').text).toBe('Keep ');
  expect(taskSuggestions().action).toBe('Write criteria myself');
  const current = taskSuggestions({
    title: 'Track',
    completed: false,
    revision: 1,
    criteria: [],
    sessionIds: [],
  });
  expect(current.action).toBe('View task and evidence');
  expect(current.command).toContain('Update');
  expect(JSON.stringify([current, taskSuggestions()])).not.toContain('delete');
});
