import type { NativeAttention } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useEvent } from '../../../api/hooks.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useApp } from '../../../state/app.tsx';
import { trustOption } from '../nativeTrust.ts';

/** `native.attention`: a terminal dialog to answer, a queued message, transcript health (W3). */
export function useAttention(sessionId: string): NativeAttention | null {
  const { api, conn } = useApp();
  const [a, setA] = useState<NativeAttention | null>(null);
  useEffect(() => {
    if (conn !== 'open') return;
    let live = true;
    api.call('native.attention', { sessionId }).then(
      (r) => live && setA(r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, conn, sessionId]);
  useEvent('native.attention', (ev) => {
    if (ev.sessionId === sessionId) setA(ev);
  });
  return a;
}

/**
 * "Claude is asking you something": a dialog in Claude's terminal with no hook behind it (trust,
 * startup promos, menus), plus the queued-message banner. An option button is the user's own
 * click: arrow keys to it, then Enter, written to Claude's terminal like typing them (§4.3 rule 8
 * covers the agent, never the user). The phone gets the text only.
 */
export function NativeAsk({
  attention,
  onTerminal,
  onCancelQueued,
  afterChoose,
  inChat = false,
  workingPath,
}: {
  attention: NativeAttention | null;
  /** "Answer in the terminal": focus it, or switch the chat view to it. */
  onTerminal: () => void;
  onCancelQueued: () => void;
  afterChoose?: () => void;
  /** The queued message is in the chat above: say what happens to it, not what it says. */
  inChat?: boolean;
  workingPath?: string | undefined;
}) {
  const { api, toast } = useApp();
  const desktop = api.role === 'desktop';
  const d = attention?.dialog;
  const trust = desktop && !!workingPath && /do you trust the files in this folder/i.test(d?.title ?? '');
  // A new question takes the keyboard when nothing else holds it, so Enter answers with the
  // highlighted option. Never from a draft in the composer or from Claude's own terminal.
  const cur = useRef<HTMLButtonElement>(null);
  const key = d ? `${d.title ?? ''}|${d.options.map((o) => o.label).join('|')}` : '';
  useEffect(() => {
    if (!key) return;
    const a = document.activeElement as HTMLElement | null;
    const idle =
      !a ||
      a === document.body ||
      (a instanceof HTMLTextAreaElement && !a.value && !a.classList.contains('xterm-helper-textarea'));
    if (idle) cur.current?.focus({ preventScroll: true });
  }, [key]);
  const choose = (n: number) => {
    const tid = attention?.terminalId;
    if (!d || !tid) return;
    const from = d.options.find((o) => o.selected)?.n ?? 1;
    const step = n > from ? '\x1b[B' : '\x1b[A';
    const data = `${step.repeat(Math.abs(n - from))}\r`;
    api.call('terminal.write', { terminalId: tid, data }).catch((e: Error) => toast(e.message, 'error'));
    afterChoose?.();
  };
  return (
    <>
      {d && (
        <div className="native-ask" role="alert" data-testid="native-ask">
          <div className="row native-ask-hd">
            <i className="dot wait" aria-hidden="true" />
            <div className="native-ask-txt">
              <div className="b">
                {trust ? 'Claude Code asks whether you trust this folder' : 'Claude is asking you something'}
              </div>
              {trust ? (
                <div className="t2 sm">
                  Claude can read instructions and code in <code>{workingPath}</code>. Trust it only if you
                  recognize this project.
                </div>
              ) : (
                <div className="t2 sm ell">{d.title ?? 'See its terminal.'}</div>
              )}
            </div>
          </div>
          {desktop ? (
            <div className="row native-ask-opts">
              {d.options.map((o) => (
                <button
                  key={o.n}
                  type="button"
                  // The highlight is Claude's cursor, not a recommendation: same weight for every option.
                  ref={o.selected ? cur : undefined}
                  className={`btn sm${o.selected ? ' native-ask-cur' : ''}`}
                  title={o.selected ? 'Highlighted in Claude’s terminal' : undefined}
                  onClick={() => choose(o.n)}
                >
                  {trust ? trustOption(o.label) : o.label}
                </button>
              ))}
              <button type="button" className="btn sm ghost" onClick={onTerminal}>
                <Icon name="term" size="s" />
                Answer in the terminal
              </button>
            </div>
          ) : (
            <div className="t3 sm">Answer it in Claude’s terminal on your desktop.</div>
          )}
        </div>
      )}
      {attention?.queued && (
        <div className="banner native-queued" data-testid="native-queued">
          <Icon name="history" size="s" />
          <span className="ell grow">
            {inChat ? (
              d ? (
                'Your task is queued. Answer the question above to start it.'
              ) : (
                'Your message will send when Claude is ready.'
              )
            ) : (
              <>
                Queued: <span className="b">{attention.queued}</span>
                <span className="t3"> · sends when Claude’s input box is free</span>
              </>
            )}
          </span>
          <button type="button" className="btn sm ghost" onClick={onCancelQueued}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}
