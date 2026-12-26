import { describe, expect, it } from 'vitest';
import { parseTranscriptLine } from '../src/modules/agents/claude-native/transcript.ts';

const line = (model: string, text: string) =>
  JSON.stringify({
    type: 'assistant',
    uuid: 'u1',
    timestamp: '2026-12-09T18:40:41.000Z',
    message: { role: 'assistant', model, content: [{ type: 'text', text }] },
  });

describe('transcript lines', () => {
  it("Claude Code's synthetic stand-ins are not the agent's reply", () => {
    // Written by Claude Code itself when an interrupted turn is resumed.
    expect(parseTranscriptLine(line('<synthetic>', 'No response requested.'))).toEqual([]);
  });

  it('a real reply is read, with its model', () => {
    expect(parseTranscriptLine(line('claude-sonnet-5-5', 'Done.'))).toEqual([
      {
        kind: 'agent',
        id: 'u1:0',
        at: '2026-12-09T18:40:41.000Z',
        text: 'Done.',
        model: 'claude-sonnet-5-5',
      },
    ]);
  });
});

describe('Claude Code shortened messages', () => {
  const thinking = (text: string, marker?: unknown) =>
    JSON.stringify({
      type: 'assistant',
      uuid: 'progress',
      ...(marker === undefined ? {} : { staysIfReplyIsCut: marker }),
      message: { content: [{ type: 'thinking', thinking: text }] },
    });

  it('reads a marked summary as visible agent text and ignores empty thinking', () => {
    expect(parseTranscriptLine(thinking('The first check passed.', true))).toEqual([
      expect.objectContaining({ kind: 'agent', text: 'The first check passed.', shortened: true }),
    ]);
    expect(parseTranscriptLine(thinking('  ', true))).toEqual([]);
  });

  it.each([undefined, false, 'true', 1, null])('keeps thinking folded with marker %s', (marker) => {
    expect(parseTranscriptLine(thinking('Check the sample.', marker))).toEqual([
      expect.objectContaining({ kind: 'thought', text: 'Check the sample.' }),
    ]);
  });
});
