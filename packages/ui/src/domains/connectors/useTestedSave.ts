import type { ConnectorCheck } from '@aieditor/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { canSaveConnector } from './health.ts';
import type { ConnectorDraft } from './logic.ts';

export type TestDraft = (d: ConnectorDraft) => Promise<ConnectorCheck>;
export type SaveDraft = (
  d: ConnectorDraft,
  check: ConnectorCheck | undefined,
) => Promise<boolean | undefined>;

/** Reach the server as entered. An older one that only speaks SSE is found without asking the user. */
export async function testSetup(d: ConnectorDraft, test: TestDraft) {
  if (!d.enabled) return { draft: d, check: undefined };
  const check = await test(d);
  if (check.ok || check.kind !== 'not_mcp' || d.transport !== 'http') return { draft: d, check };
  const older = { ...d, transport: 'sse' as const };
  const again = await test(older);
  return again.ok ? { draft: older, check: again } : { draft: d, check };
}

/** One button: test the setup, then save what answered. Editing or closing calls off the save. */
export function useTestedSave(test: TestDraft, save: SaveDraft) {
  const [phase, setPhase] = useState<'idle' | 'testing' | 'saving'>('idle');
  const [check, setCheck] = useState<ConnectorCheck | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const attempt = useRef(0);
  useLayoutEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );
  const write = async (d: ConnectorDraft, result?: ConnectorCheck) => {
    const mine = attempt.current;
    setPhase('saving');
    const saved = await save(d, result);
    if (mine !== attempt.current) return;
    setPhase('idle');
    setSaveFailed(!saved);
  };
  return {
    phase,
    check,
    saveFailed,
    edited: () => {
      attempt.current++;
      setPhase('idle');
      setCheck(null);
      setSaveFailed(false);
    },
    submit: async (d: ConnectorDraft) => {
      setSaveFailed(false);
      // A sign-in the agent handles is shown first; the second press saves it as it is.
      if (d.enabled && canSaveConnector(check, d.transport !== 'stdio', d.secrets.length > 0))
        return write(d, check);
      const mine = ++attempt.current;
      setCheck(null);
      setPhase('testing');
      const result = await testSetup(d, test);
      if (mine !== attempt.current) return;
      if (!result.check || result.check.ok) return write(result.draft, result.check);
      setCheck(result.check);
      setPhase('idle');
    },
  };
}

export type TestedSave = ReturnType<typeof useTestedSave>;
