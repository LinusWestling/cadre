import { flaggedPromptChoices, folderTrustChoices, type SessionSummary } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { NativeAsk } from '../../../domains/sessions/components/NativeAttention.tsx';
import { useAttention, useSessionActions } from '../../../domains/sessions/data.ts';
import { useApp } from '../../../state/app.tsx';

/** Keep Claude in chat. The desktop PTY is reserved for recovery. */
export function NativeSwitch({
  s,
  chat,
  terminal,
}: {
  s: SessionSummary;
  chat: (x: {
    waitingForTrust: boolean;
    nativeBlock: string | undefined;
    aboveComposer: ReactNode;
  }) => ReactNode;
  terminal: () => ReactNode;
}) {
  const { api } = useApp();
  const actions = useSessionActions(s.id);
  const attention = useAttention(s.id);
  if (
    api.role === 'desktop' &&
    (attention?.transcript === 'broken' || (attention?.blockedDraft && !attention.returnedDraft))
  )
    return terminal();
  return chat({
    nativeBlock: attention?.returnedDraft
      ? 'Clear Claude’s draft above before sending your next message.'
      : flaggedPromptChoices(attention?.dialog)
        ? 'Choose how to continue above before sending a new message.'
        : undefined,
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
