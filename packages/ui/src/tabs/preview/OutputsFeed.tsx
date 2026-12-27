import type { PreviewItem } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { FileIcon } from '../../design/FileIcon.tsx';
import { Empty } from '../../design/layout.tsx';
import { SetupActions } from '../../domains/onboarding/SetupActions.tsx';
import { useSignedUrl } from '../../domains/preview/useSignedUrl.ts';
import { excerptKey, fetchExcerpt, outputSessionName, selectedExcerpt } from './outputMeta.ts';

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

function Excerpt({ item }: { item: PreviewItem }) {
  const { url, error } = useSignedUrl(item.repoId, item.path);
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const update = (value: string) => {
      if (!controller.signal.aborted) setText(value);
    };
    setText(undefined);
    void fetchExcerpt(url, controller.signal).then(
      (result) => update(result || 'Empty file'),
      () => update('Couldn’t load excerpt'),
    );
    return () => controller.abort();
  }, [url]);
  return (
    <pre className="pv-excerpt sm" aria-live="polite">
      {error ? 'Couldn’t load excerpt' : (text ?? 'Loading…')}
    </pre>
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
  const [peek, setPeek] = useState<string>();
  const selected = selectedExcerpt(items, peek);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <section className="panel grow rel" data-testid="preview-outputs">
      <div className="ph">
        <b>Agent outputs</b>
      </div>
      <p className="pv-output-description t2 sm">
        Files your agents made here. Cleared when you archive the chat.
      </p>
      <div className="fill pv-output-split">
        <div className="fill pv-scroll">
          {items.length === 0 ? (
            <Empty icon="agent" title="No agent outputs yet" action={<SetupActions />}>
              Files an agent creates for Preview appear here.
            </Empty>
          ) : (
            <div className="pv-outputs">
              {items.map((i) => {
                const madeAt = new Date(i.mtimeMs);
                const chat = outputSessionName(i.sessionId ? sessionName(i.sessionId) : undefined);
                const key = excerptKey(i);
                return (
                  <div
                    className="pv-output"
                    data-peeking={(key && key === peek) || undefined}
                    key={key ?? i.id}
                  >
                    <button type="button" className="card" onClick={() => open(i)} data-testid="output-card">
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
                    {key && (
                      <button
                        type="button"
                        className="btn sm pv-peek"
                        ref={selected === i ? trigger : undefined}
                        aria-expanded={peek === key}
                        aria-label={`Peek at ${i.path}`}
                        onClick={() => setPeek(peek === key ? undefined : key)}
                      >
                        {peek === key ? 'Fold' : 'Peek'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {selected && (
          <section className="pv-readout" aria-label="Output excerpt">
            <div className="row gap-2">
              <b className="mono sm ell grow" title={selected.path}>
                {selected.path}
              </b>
              <button type="button" className="btn sm" onClick={() => open(selected)}>
                Open
              </button>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => {
                  trigger.current?.focus();
                  setPeek(undefined);
                }}
              >
                Close
              </button>
            </div>
            <Excerpt key={peek} item={selected} />
          </section>
        )}
      </div>
    </section>
  );
}
