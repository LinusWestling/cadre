import { type ReactNode, useContext } from 'react';
import { useAction } from '../../../api/action.ts';
import { useApp, useAppOptional } from '../../../state/app.tsx';
import { beginPreviewLookup, requestPreview } from '../../../state/previewLink.ts';
import { isChatHtml, readChatHtml } from '../deviceHtml.ts';
import { sessionFilePreview } from '../sessionFilePreview.ts';
import { ShowChatHtml } from './ChatHtml.tsx';
import './chatFileLink.css';

interface ChatFileLinkProps {
  sessionId: string;
  path: string;
  previewHref?: string;
  children: ReactNode;
}

export function ChatFileLink(props: ChatFileLinkProps) {
  const app = useAppOptional();
  if (app?.api.role === 'device') return <DeviceFileLink {...props} />;
  return app?.api.role === 'desktop' ? <OpenFileLink {...props} /> : props.children;
}

function OpenFileLink({ sessionId, path, children, previewHref }: ChatFileLinkProps) {
  const { api, repo, repos, checkout, showCheckout, setTab } = useApp();
  const [openFile, busy] = useAction(async (origin: DOMRect | null) => {
    const current = beginPreviewLookup();
    const roots = [checkout?.info, repo, ...repos].filter((r) => r != null);
    const item = await sessionFilePreview(api, sessionId, path, roots).catch((error) => {
      // Preserve preview: links relative to another recent repo when the session has no match.
      if (previewHref && error?.code === 'not_found') return null;
      throw error;
    });
    if (!current()) return;
    if (!item && previewHref) {
      requestPreview(previewHref, origin);
      setTab('preview');
      return;
    }
    if (!item) return;
    if (item.repoId !== (checkout?.info ?? repo)?.id || (checkout && !checkout.info)) {
      const target = await api.call('repo.get', { repoId: item.repoId });
      if (!current()) return;
      showCheckout(target);
    }
    requestPreview(item, origin);
    setTab('preview');
  });

  return (
    <button
      type="button"
      className="bare chat-file-link"
      title={`Open ${path} in Preview`}
      disabled={busy}
      onClick={(e) => void openFile(e.detail ? e.currentTarget.getBoundingClientRect() : null)}
    >
      {children}
    </button>
  );
}

/** Paired phones have no Preview tab. Their separate viewer accepts only the device-bound file grant. */
function DeviceFileLink({ sessionId, path, children }: ChatFileLinkProps) {
  const { api } = useApp();
  const viewer = useContext(ShowChatHtml);
  const html = isChatHtml(path);
  const [openFile, busy] = useAction(async (tab: Window | null) => {
    try {
      const showHtml = html ? viewer?.begin() : null;
      const file = await api.call('session.fileUrl', { sessionId, path });
      if (html) {
        if (!showHtml) throw new Error('Open the chat to view this file.');
        showHtml({ name: path.split(/[\\/]/).pop() || path, html: await readChatHtml(file.url) });
        return;
      }
      if (tab) tab.location.replace(new URL(file.url, window.location.origin));
      else window.location.assign(file.url);
    } catch (error) {
      tab?.close();
      throw error;
    }
  });
  return (
    <button
      type="button"
      className="bare chat-file-link"
      title={path}
      disabled={busy}
      onClick={() => {
        // Safari requires the new tab to be opened during the tap.
        const tab = html ? null : window.open('about:blank', '_blank');
        if (tab) tab.opener = null;
        void openFile(tab);
      }}
    >
      {children}
    </button>
  );
}
