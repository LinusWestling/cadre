import type { PreviewItem } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { FileIcon } from '../../design/FileIcon.tsx';
import { useEscape } from '../../design/hooks/useEscape.ts';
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

function Excerpt({ item, onRetry }: { item: PreviewItem; onRetry: () => void }) {
  const { url, error } = useSignedUrl(item.repoId, item.path);

  const [failed, fail] = useState(false);
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (!url) return;
    fail(false);
    const controller = new AbortController();
    const update = (value: string) => {
      if (!controller.signal.aborted) setText(value);
    };
    setText(undefined);
    void fetchExcerpt(url, controller.signal).then(
      (result) => update(result || 'Empty file'),
      () => {
        if (!controller.signal.aborted) fail(true);
      },
    );
    return () => controller.abort();
  }, [url]);
  if (error || failed)
    return (
      <button type="button" className="btn sm" onClick={onRetry}>
        Retry excerpt
      </button>
    );
  return (
    <pre className="pv-excerpt sm" aria-live="polite">
      {text ?? 'Loading…'}
    </pre>
  );
}

/** Files agents made here, newest first, with the chat that made them. */
export function OutputsFeed({
  items,
  loading,
  sessionName,
  open,
}: {
  items: PreviewItem[];
  loading: boolean;
  sessionName: (id: string) => string | undefined;
  open: (i: PreviewItem, card?: HTMLElement) => void;
}) {
  const [attempt, retry] = useState(0);
  const [peek, setPeek] = useState<string>();
  const selected = selectedExcerpt(items, peek);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedCard = useRef<HTMLButtonElement>(null);
  const close = () => {
    trigger.current?.focus();
    setPeek(undefined);
  };
  useEscape(close, !!selected);
  return (
    <section tabIndex={-1} className="panel grow rel pv-feed" data-testid="preview-outputs">
      <div className="ph">
        <b>Agent outputs</b>
      </div>
      <p className="pv-output-description t2 sm">
        Files your agents made here. Cleared when you archive the chat.
      </p>
      <div className="fill pv-output-split">
        <div className="fill pv-scroll">
          {loading ? (
            <Empty>Loading outputs…</Empty>
          ) : items.length === 0 ? (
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
                    <button
                      type="button"
                      className="card"
                      data-output-id={i.id}
                      ref={selected === i ? selectedCard : undefined}
                      onClick={(event) => open(i, event.currentTarget)}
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
        <div className="pv-peek-slot" data-open={!!selected || undefined}>
          {selected && (
            <section className="pv-readout" aria-label="Output excerpt">
              <div className="row gap-2">
                <b className="mono sm ell grow" title={selected.path}>
                  {selected.path}
                </b>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => open(selected, selectedCard.current ?? undefined)}
                >
                  Open
                </button>
                <button type="button" className="btn sm ghost" onClick={close}>
                  Close
                </button>
              </div>
              <Excerpt
                key={JSON.stringify([peek, attempt])}
                onRetry={() => retry((n) => n + 1)}
                item={selected}
              />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
