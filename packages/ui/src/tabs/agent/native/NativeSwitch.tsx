import type { SessionSummary } from '@aieditor/shared';
import type { ReactNode } from 'react';
import { usePref } from '../../../design/hooks/usePref.ts';
import { Icon } from '../../../design/Icon.tsx';
import { NativeAsk } from '../../../domains/sessions/components/NativeAttention.tsx';
import { useAttention, useSessionActions } from '../../../domains/sessions/data.ts';
import { useApp } from '../../../state/app.tsx';
import { type NativeView, nativeLayout } from '../taskView.ts';

const KEY = 'native-view:';

/**
 * Claude native mode, chat by default (W3). The real `claude` keeps running in its PTY; the chat
 * is W2's timeline fed from Claude's transcript + hooks. The header toggle shows the raw TUI at any
 * time; the view falls back to it by itself only when the transcript cannot be followed.
 */
export function NativeSwitch({
  s,
  chat,
  terminal,
  taskOpen,
}: {
  s: SessionSummary;
  chat: (x: { headerExtra: ReactNode; aboveComposer: ReactNode }) => ReactNode;
  taskOpen: boolean;
  terminal: (x: { headerExtra: ReactNode; taskDialog: boolean }) => ReactNode;
}) {
  const { api } = useApp();
  const actions = useSessionActions(s.id);
  const attention = useAttention(s.id);
  const [picked, pick] = usePref<NativeView>(KEY + s.id, 'chat', (raw) =>
    raw === 'terminal' ? 'terminal' : 'chat',
  );
  const broken = attention?.transcript === 'broken';
  // The phone has no raw terminal (D15): it always gets the chat.
  const desktop = api.role === 'desktop';
  const { view, taskDialog } = nativeLayout(picked, desktop, broken, taskOpen);
  const stop = () => void actions.cancel();

  const toggle = desktop && (
    <button
      type="button"
      className={`chip ag-chipbtn${view === 'terminal' ? ' on' : ''}`}
      data-testid="native-view-toggle"
      disabled={broken}
      title={
        broken
          ? 'Claude’s transcript can’t be read, so only its terminal is shown'
          : view === 'chat'
            ? 'Show Claude’s own terminal'
            : 'Back to the chat'
      }
      onClick={() => pick(view === 'chat' ? 'terminal' : 'chat')}
    >
      <Icon name={view === 'chat' ? 'term' : 'agent'} size="s" />
      {view === 'chat' ? 'Terminal' : 'Chat'}
    </button>
  );

  if (view === 'terminal') return <>{terminal({ headerExtra: toggle, taskDialog })}</>;
  return (
    <>
      {chat({
        headerExtra: toggle,
        aboveComposer: (
          <NativeAsk
            inChat
            workingPath={s.worktreePath}
            attention={attention}
            onTerminal={() => pick('terminal')}
            onCancelQueued={stop}
          />
        ),
        // Sending never switches views. A message that starts with `/` (a skill such as /delegate) is
        // delivered as text (the gate prefixes a space, ARCHITECTURE §4.3 rule 3; only /btw runs as a
        // command), so Claude answers it in the transcript and it belongs in the chat. Claude's own
        // menus (/mcp, /cost …) are typed in the Terminal view.
      })}
    </>
  );
}
