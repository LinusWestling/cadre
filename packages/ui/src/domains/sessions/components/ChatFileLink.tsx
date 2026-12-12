import type { ReactNode } from 'react';
import { useAction } from '../../../api/action.ts';
import { useApp, useAppOptional } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import './chatFileLink.css';

interface ChatFileLinkProps {
  sessionId: string;
  path: string;
  children: ReactNode;
}

export function ChatFileLink(props: ChatFileLinkProps) {
  const app = useAppOptional();
  return app ? <OpenFileLink {...props} /> : props.children;
}

function OpenFileLink({ sessionId, path, children }: ChatFileLinkProps) {
  const { api } = useApp();
  const [openFile, busy] = useAction(async (tab: Window | null) => {
    try {
      const file = await api.call('session.fileUrl', { sessionId, path });
      if (desktop && file.desktopPath) await desktop.openPath(file.desktopPath);
      else if (tab) tab.location.replace(new URL(file.url, window.location.origin));
      else window.location.assign(file.url);
    } catch (error) {
      tab?.close();
      throw error;
    }
  });
  const open = () => {
    // Safari only allows opening a tab during the tap. Reserve it before the RPC round trip.
    const tab = desktop ? null : window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    void openFile(tab);
  };

  return (
    <button
      type="button"
      className="bare chat-file-link"
      title={path}
      disabled={busy}
      onClick={() => void open()}
    >
      {children}
    </button>
  );
}
