import type { ReactNode } from 'react';
import { useAction } from '../../../api/action.ts';
import { useApp, useAppOptional } from '../../../state/app.tsx';
import { beginPreviewLookup, requestPreview } from '../../../state/previewLink.ts';
import { sessionFilePreview } from '../sessionFilePreview.ts';
import './chatFileLink.css';

interface ChatFileLinkProps {
  sessionId: string;
  path: string;
  previewHref?: string;
  children: ReactNode;
}

export function ChatFileLink(props: ChatFileLinkProps) {
  const app = useAppOptional();
  return app?.api.role === 'desktop' ? <OpenFileLink {...props} /> : props.children;
}

function OpenFileLink({ sessionId, path, children, previewHref }: ChatFileLinkProps) {
  const { api, repo, repos, checkout, setPreviewRepo, setTab } = useApp();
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
      setPreviewRepo(target);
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
