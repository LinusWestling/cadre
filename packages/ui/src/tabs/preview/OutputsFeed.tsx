import type { PreviewItem } from '@aieditor/shared';
import { useState } from 'react';
import { FileIcon } from '../../design/FileIcon.tsx';
import { Empty } from '../../design/layout.tsx';
import { useSignedUrl } from '../../domains/preview/useSignedUrl.ts';
import { outputSessionName } from './outputMeta.ts';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ImageThumb({ item }: { item: PreviewItem }) {
  const { url } = useSignedUrl(item.repoId, item.path);
  const [failedUrl, setFailedUrl] = useState<string>();
  return url && failedUrl !== url ? (
    <img src={url} alt="" className="pv-thumb-img" loading="lazy" onError={() => setFailedUrl(url)} />
  ) : (
    <FileIcon kind={item.kind} path={item.path} size={40} />
  );
}

/** Files agents made here, newest first, with the chat that made them. */
export function OutputsFeed({
  items,
  sessionName,
  open,
}: {
  items: PreviewItem[];
  sessionName: (id: string) => string | undefined;
  open: (i: PreviewItem) => void;
}) {
  return (
    <section className="panel grow rel" data-testid="preview-outputs">
      <div className="ph">
        <b>Agent outputs</b>
      </div>
      <p className="pv-output-description t2 sm">
        Files your agents made here. Cleared when you archive the chat.
      </p>
      <div className="fill pv-scroll">
        {items.length === 0 ? (
          <Empty icon="agent">No files from your agents yet.</Empty>
        ) : (
          <div className="pv-outputs">
            {items.map((i) => {
              const madeAt = new Date(i.mtimeMs);
              const chat = outputSessionName(i.sessionId ? sessionName(i.sessionId) : undefined);
              return (
                <button
                  key={i.id}
                  type="button"
                  className="card"
                  onClick={() => open(i)}
                  data-testid="output-card"
                >
                  <span className="thumb">
                    {i.kind === 'image' || i.kind === 'svg' ? (
                      <ImageThumb key={i.mtimeMs} item={i} />
                    ) : (
                      <FileIcon kind={i.kind} path={i.path} size={40} />
                    )}
                  </span>
                  <span className="stack pv-output-meta">
                    <b className="mono sm ell" title={i.path}>
                      {i.path}
                    </b>
                    <span className="t3 xs ell" title={chat}>
                      {chat}
                    </span>
                    <time className="t3 xs" dateTime={madeAt.toISOString()}>
                      {dateTime.format(madeAt)}
                    </time>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
