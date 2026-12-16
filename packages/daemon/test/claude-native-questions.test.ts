// AskUserQuestion in Claude native mode: the PermissionRequest hook becomes a question card, and the
// answers go back as `updatedInput.answers` (question text → label, multi-select joined with ", ").
import type { SessionState } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { GateState } from '../src/modules/agents/claude-native/gate.ts';
import { ToolHooks } from '../src/modules/agents/claude-native/toolHooks.ts';
import {
  answersText,
  askQuestions,
  cleanAnswers,
  toolTitle,
} from '../src/modules/agents/claude-native/tools.ts';
import { recordingSink } from './claude-native-helpers.ts';

const INPUT = {
  questions: [
    {
      question: 'Which library should we use?',
      header: 'Library',
      options: [
        { label: 'date-fns (Recommended)', description: 'Small, tree-shakable' },
        { label: 'dayjs', description: 'Moment-like API' },
      ],
      multiSelect: false,
    },
    {
      question: 'Which features do you want?',
      header: 'Features',
      options: [
        { label: 'Timezones', description: 'IANA zones' },
        { label: 'Locales', description: 'i18n' },
      ],
      multiSelect: true,
    },
  ],
};

function rig() {
  const { sink, log } = recordingSink();
  const gate = new GateState();
  let state: SessionState = 'running';
  let interrupts = 0;
  const tools = new ToolHooks({
    cwd: '/repo',
    sink,
    gate,
    sinkFor: () => ({ sink, sessionId: 's1' }),
    state: () => state,
    setState: (s) => {
      state = s;
    },
    watchInterrupt: () => {
      interrupts++;
    },
  });
  const ask = (input: Record<string, unknown> = INPUT, ac = new AbortController()) => {
    tools.preTool({
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: input,
      tool_use_id: 'toolu_q',
    });
    const reply = tools.permission(
      { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: input },
      ac.signal,
      false,
    );
    return { reply, ac, id: (log.permissions.at(-1) as { id: string } | undefined)?.id ?? '' };
  };
  return { tools, log, gate, ask, state: () => state, interrupts: () => interrupts };
}

describe('AskUserQuestion questions', () => {
  it('reads Claude Code’s input; anything else is left to the terminal', () => {
    expect(askQuestions(INPUT)).toEqual([
      {
        question: 'Which library should we use?',
        header: 'Library',
        options: [
          { label: 'date-fns (Recommended)', description: 'Small, tree-shakable' },
          { label: 'dayjs', description: 'Moment-like API' },
        ],
        multiSelect: false,
      },
      {
        question: 'Which features do you want?',
        header: 'Features',
        options: [
          { label: 'Timezones', description: 'IANA zones' },
          { label: 'Locales', description: 'i18n' },
        ],
        multiSelect: true,
      },
    ]);
    expect(askQuestions({})).toBeUndefined();
    expect(askQuestions({ questions: [] })).toBeUndefined();
    expect(
      askQuestions({ questions: [{ question: 'q', options: [{ description: 'no label' }] }] }),
    ).toBeUndefined();
    expect(toolTitle('AskUserQuestion', INPUT, '/repo', true)).toBe('AskUserQuestion(Library, Features)');
  });

  it('titles a row with the bare argument, except a file name that starts with the tool’s verb', () => {
    expect(toolTitle('Read', { file_path: '/repo/src/a.ts' }, '/repo', true)).toBe('src/a.ts');
    expect(toolTitle('Read', { file_path: '/repo/Read me.md' }, '/repo', true)).toBe('Read(Read me.md)');
  });

  it('keeps only answers to the asked questions', () => {
    const qs = askQuestions(INPUT) ?? [];
    expect(
      cleanAnswers(qs, {
        'Which library should we use?': ' dayjs ',
        other: 'x',
        'Which features do you want?': '',
      }),
    ).toEqual({
      'Which library should we use?': 'dayjs',
    });
    expect(cleanAnswers(qs, { other: 'x' })).toBeUndefined();
  });

  it('shows the answers as the finished tool call’s output', () => {
    const answers = {
      'Which library should we use?': 'dayjs',
      'Which features do you want?': 'Timezones, Locales',
    };
    expect(answersText({ ...INPUT, answers }, undefined)).toBe(
      'Library → dayjs\nFeatures → Timezones, Locales',
    );
    expect(answersText(INPUT, { answers })).toBe('Library → dayjs\nFeatures → Timezones, Locales');
    expect(answersText(INPUT, {})).toBeUndefined();
  });
});

describe('ToolHooks: question cards', () => {
  it('raises a question card and answers the hook with updatedInput.answers', async () => {
    const r = rig();
    const { reply, id } = r.ask();
    expect(r.log.permissions).toHaveLength(1);
    expect(r.log.permissions[0]).toMatchObject({
      kind: 'question',
      title: 'Claude has 2 questions',
      toolCallId: 'toolu_q',
      questions: askQuestions(INPUT),
      options: [
        { id: 'allow_once', kind: 'allow_once' },
        { id: 'reject_once', kind: 'reject_once' },
      ],
    });
    expect(r.state()).toBe('waiting');
    expect(r.gate.permissions.size).toBe(1);
    const answers = {
      'Which library should we use?': 'dayjs',
      'Which features do you want?': 'Timezones, Locales',
    };
    r.tools.respond(id, 'allow_once', answers);
    expect(await reply).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...INPUT, answers } },
      },
    });
    expect(r.gate.permissions.size).toBe(0);
    expect(r.state()).toBe('running');
  });

  it('refuses a submit without answers, and keeps the card open', () => {
    const r = rig();
    const { id } = r.ask();
    expect(() => r.tools.respond(id, 'allow_once')).toThrow(/Answer the questions/);
    expect(() => r.tools.respond(id, 'allow_once', { unrelated: 'x' })).toThrow(/Answer the questions/);
    expect(() => r.tools.respond(id, 'allow_always', {})).toThrow(/Unknown option/);
    expect(r.tools.openPermissions).toBe(1);
  });

  it('skip denies the tool with a message, so Claude goes on', async () => {
    const r = rig();
    const { reply, id } = r.ask();
    r.tools.respond(id, 'reject_once');
    expect(await reply).toMatchObject({
      hookSpecificOutput: { decision: { behavior: 'deny', message: expect.stringContaining('skipped') } },
    });
  });

  it('is never auto-allowed (Yolo) nor answered by the Yolo switch', () => {
    const r = rig();
    r.tools.preTool({
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: INPUT,
      tool_use_id: 't',
    });
    const reply = r.tools.permission(
      { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: INPUT },
      new AbortController().signal,
      true,
    );
    expect(reply).toBeInstanceOf(Promise);
    expect(r.log.permissions).toHaveLength(1);
    expect(r.tools.permissionIds()).toEqual([]);
  });

  it('input it cannot read stays with the terminal dialog', () => {
    const r = rig();
    const { reply } = r.ask({ q: 1 });
    expect(reply).toEqual({});
    expect(r.log.permissions).toEqual([]);
  });

  it('answered in the terminal: PostToolUse (input now with answers) withdraws the card by tool_use_id', async () => {
    const r = rig();
    const { reply, id } = r.ask();
    const answers = { 'Which library should we use?': 'dayjs' };
    r.tools.postTool(
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'AskUserQuestion',
        tool_input: { ...INPUT, answers },
        tool_use_id: 'toolu_q',
        tool_response: { ...INPUT, answers },
      },
      false,
    );
    expect(await reply).toEqual({});
    expect(r.log.gone).toEqual([[id, 'answered-elsewhere']]);
    expect(r.log.tools.at(-1)).toMatchObject({
      id: 'toolu_q',
      status: 'completed',
      output: 'Library → dayjs',
    });
    expect(() => r.tools.respond(id, 'allow_once', answers)).toThrow(/Already answered/);
  });

  it('Esc in the terminal closes the hook request: the card goes', async () => {
    const r = rig();
    const { reply, ac, id } = r.ask();
    ac.abort();
    expect(await reply).toEqual({});
    expect(r.log.gone).toEqual([[id, 'answered-elsewhere']]);
    expect(r.interrupts()).toBe(1);
  });
});
