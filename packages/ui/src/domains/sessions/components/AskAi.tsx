import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Menu, type MenuItem, PortalPopover } from '../../../design/Popover.tsx';
import { useApp } from '../../../state/app.tsx';
import { TextArea } from '../../TextArea.tsx';
import {
  type AskSelection,
  type AskSource,
  buildAskPrompt,
  type LineRange,
  lineLabel,
  linesOfRange,
  quotePreview,
} from '../askAi.ts';
import { useStartAsk } from '../startAsk.ts';
import './askAi.css';

/** Reads the marked text of a view that has its own rows (a diff). Null: take the text as selected. */
export type SelectionReader = (range: Range, root: HTMLElement) => AskSelection | null;

interface Point {
  x: number;
  y: number;
}
type Pointer = { clientX: number; clientY: number; preventDefault: () => void };

/** Lines of a selection inside an element whose text is the file itself (`data-file-text`, a source view). */
function fileLines(range: Range): LineRange | undefined {
  const node = range.commonAncestorContainer;
  const el = (node instanceof Element ? node : node.parentElement)?.closest('[data-file-text]');
  if (!el) return undefined;
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return linesOfRange(el.textContent ?? '', start, start + range.toString().length);
}

/** The page selection inside `root`. One that runs past the view is cut to it, and shown that way. */
function readSelection(root: HTMLElement, read: SelectionReader | undefined): AskSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  let range = sel.getRangeAt(0);
  if (!range.intersectsNode(root)) return null;
  const startsIn = root.contains(range.startContainer);
  const endsIn = root.contains(range.endContainer);
  if (!startsIn || !endsIn) {
    range = range.cloneRange();
    if (!startsIn) range.setStart(root, 0);
    if (!endsIn) range.setEnd(root, root.childNodes.length);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const own = read?.(range, root);
  if (own) return own.text.trim() ? own : null;
  const text = sel.toString();
  return text.trim() ? { text, lines: fileLines(range) } : null;
}

/**
 * "Ask AI" about marked text in a view that shows a file. Right-clicking a selection opens a small menu
 * (Ask AI, Copy); Ask AI opens a question box there, and sending starts a new session with the file, the
 * lines and the marked text. Without a selection nothing is handled, so the default menu stays.
 *
 * Put `onContextMenu` on the element that holds the text and render `layer` anywhere. A view that keeps
 * its own selection (the code editor) calls `open` instead. `read` understands a view with its own rows.
 */
export function useAskAi(
  source: AskSource | null,
  read?: SelectionReader,
): {
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  /** Open the menu for a selection the caller read itself; `more` adds items below Copy. */
  open: (e: Pointer, sel: AskSelection, more?: MenuItem[]) => void;
  layer: ReactNode;
} {
  const [menu, setMenu] = useState<{ at: Point; sel: AskSelection; more: MenuItem[] } | null>(null);
  const [asking, setAsking] = useState<{ at: Point; sel: AskSelection; source: AskSource } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeAsk = useCallback(() => setAsking(null), []);
  // Another file, or the tab was hidden: what is open belongs to the text that was on screen.
  const path = source?.path;
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when the file changes
  useEffect(
    () => () => {
      setMenu(null);
      setAsking(null);
    },
    [path],
  );

  const open = (e: Pointer, sel: AskSelection, more: MenuItem[] = []) => {
    if (!source || !sel.text.trim()) return;
    e.preventDefault();
    setAsking(null);
    setMenu({ at: { x: e.clientX, y: e.clientY }, sel, more });
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented || !source) return;
    // A text field keeps its own menu (cut, copy, paste).
    if ((e.target as Element).closest?.('input, textarea')) return;
    const sel = readSelection(e.currentTarget, read);
    if (sel) open(e, sel);
  };

  const layer = (
    <>
      {menu && source && (
        <Menu
          at={menu.at}
          width={180}
          onClose={closeMenu}
          testId="ask-menu"
          items={[
            {
              label: 'Ask AI',
              testid: 'ask-ai',
              run: () => setAsking({ at: menu.at, sel: menu.sel, source }),
            },
            {
              label: 'Copy',
              testid: 'ask-copy',
              run: () => void navigator.clipboard?.writeText(menu.sel.text),
            },
            ...menu.more,
          ]}
        />
      )}
      {asking && <AskPopup {...asking} onClose={closeAsk} />}
    </>
  );
  return { onContextMenu, open, layer };
}

/** The question box: where the text is from, a short quote of it, the question and Send. */
function AskPopup({
  at,
  source,
  sel,
  onClose,
}: {
  at: Point;
  source: AskSource;
  sel: AskSelection;
  onClose: () => void;
}) {
  const { toast } = useApp();
  const { agent, blocked, busy, start, openChat } = useStartAsk();
  const [question, setQuestion] = useState('');
  // Focus when the box appears (the popover mounts it a render later). It is placed before it is measured,
  // so focusing must not scroll the window to it.
  const focusBox = useCallback((el: HTMLTextAreaElement | null) => el?.focus({ preventScroll: true }), []);

  const send = async (text: string) => {
    const id = await start(text, (t) =>
      buildAskPrompt({ ...source, path: `${t.prefix}${source.path}` }, sel, text),
    );
    if (!id) return;
    onClose();
    // The user stays where they are reading; the chat is one press away.
    toast(`Asked ${agent} in a new chat`, 'info', { label: 'Open chat', run: () => openChat(id) });
  };
  const can = !blocked && !busy && question.trim().length > 0;
  const go = () => {
    if (can) void send(question);
  };
  const where = [
    sel.lines && `${lineLabel(sel.lines)}${sel.lines.old ? ' before the change' : ''}`,
    source.version,
  ].filter(Boolean);

  return (
    <PortalPopover at={at} width={360} onClose={onClose} className="ask-pop" testId="ask-popup">
      <div className="ask-src">
        <span className="mono ell" title={source.path}>
          {source.path}
        </span>
        {where.length > 0 && <span className="t3 xs">{where.join(' · ')}</span>}
      </div>
      <div className="ask-quote" data-testid="ask-quote">
        {quotePreview(sel.text)}
      </div>
      <label className="in ta ask-in">
        <TextArea
          ref={focusBox}
          rows={3}
          value={question}
          placeholder="Ask about this…"
          aria-label="Question"
          data-testid="ask-question"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            go();
          }}
        />
      </label>
      <div className="row">
        <span className="t3 xs ell">{blocked ?? `New chat with ${agent}`}</span>
        <span className="sp" />
        <button
          type="button"
          className={`btn sm pri${can ? '' : ' dis'}`}
          disabled={!can}
          onClick={go}
          data-testid="ask-send"
        >
          Send
        </button>
      </div>
    </PortalPopover>
  );
}
