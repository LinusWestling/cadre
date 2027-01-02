import { folderTrustChoices, type SessionSummary } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { NativeAsk } from '../../../domains/sessions/components/NativeAttention.tsx';
import { useAttention, useSessionActions } from '../../../domains/sessions/data.ts';
import { useApp } from '../../../state/app.tsx';

/** Keep Claude in chat. Only a broken transcript needs the desktop PTY fallback. */
export function NativeSwitch({
  s,
  chat,
  terminal,
}: {
  s: SessionSummary;
  chat: (x: { waitingForTrust: boolean; aboveComposer: ReactNode }) => ReactNode;
  terminal: () => ReactNode;
}) {
  const { api } = useApp();
  const actions = useSessionActions(s.id);
  const attention = useAttention(s.id);
  if (api.role === 'desktop' && attention?.transcript === 'broken') return terminal();
  return chat({
    waitingForTrust: !!s.worktreePath && !!folderTrustChoices(attention?.dialog),
    aboveComposer: (
      <NativeAsk
        inChat
        workingPath={s.worktreePath}
        attention={attention}
        onCancelQueued={() => void actions.cancel()}
      />
    ),
  });
}
