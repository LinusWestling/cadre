/** Terminal drawer (D15: desktop only) and the Claude native-mode attention state. */
import { z } from 'zod';
import type { NativeAttention, TerminalInfo } from '../domain/system.ts';
import { def } from './def.ts';
import { repoId, sessionId } from './schemas.ts';

export const terminalMethods = {
  'terminal.list': def<TerminalInfo[]>()(
    z.object({ repoId: repoId.optional(), key: z.string().min(1).max(100).optional() }).strict(),
    'desktop',
  ),
  'terminal.open': def<TerminalInfo>()(
    z
      .object({
        repoId,
        cwd: z.string().optional(),
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    'desktop',
  ),
  'terminal.run': def<TerminalInfo>()(
    z
      .object({
        repoId,
        cwd: z.string().optional(),
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
        argv: z.array(z.string().max(8000)).min(1).max(64),
        title: z.string().min(1).max(100),
        key: z.string().min(1).max(100).optional(),
      })
      .strict(),
    'desktop',
  ),
  'terminal.write': def<null>()(
    z.object({ terminalId: z.string(), data: z.string().max(1_000_000) }).strict(),
    'desktop',
  ),
  'terminal.resize': def<null>()(
    z
      .object({
        terminalId: z.string(),
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    'desktop',
  ),
  'terminal.close': def<null>()(z.object({ terminalId: z.string() }).strict(), 'desktop'),
  /** Claude native mode (W3): the current `native.attention` of a session, for a fresh view. */
  'native.attention': def<NativeAttention | null>()(z.object({ sessionId }).strict(), 'device'),
  'native.answer': def<null>()(
    z
      .object({
        sessionId,
        dialogId: z.uuid(),
        action: z.union([
          z.object({ option: z.number().int().min(1).max(99) }).strict(),
          z.object({ discardReturnedDraft: z.literal(true) }).strict(),
          z
            .object({
              key: z.enum(['up', 'down', 'left', 'right', 'tab', 'space', 'backspace', 'enter', 'escape']),
            })
            .strict(),
          z
            .object({
              // Single-line text only. Never accept control sequences or Claude command prefixes.
              text: z
                .string()
                .min(1)
                .max(2000)
                .regex(/^(?!\s*[!/])[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
            })
            .strict(),
        ]),
      })
      .strict(),
    'device',
  ),
  /** Recent output (bounded scrollback) so a re-mounted view can repaint before live `terminal.data`. */
  'terminal.snapshot': def<{ info: TerminalInfo; data: string }>()(
    z.object({ terminalId: z.string() }).strict(),
    'desktop',
  ),
} as const;
