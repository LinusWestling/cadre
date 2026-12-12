import type { AgentBackendInfo, ApprovalMode, ProviderId } from '@aieditor/shared';
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { IconButton } from '../../design/controls.tsx';
import { usePopover } from '../../design/hooks/usePopover.ts';
import { Icon } from '../../design/Icon.tsx';
import { composerButton } from '../../domains/sessions/composer.ts';
import { restoreDraft } from '../../domains/sessions/logic.ts';
import {
  applySkill,
  backspaceToken,
  insertSlash,
  type SkillToken,
  skillInsert,
  skillNames,
  skillTokens,
  slashMatches,
  slashTrigger,
  splitTokens,
  type TextEdit,
} from '../../domains/sessions/slash.ts';
import { DRAFT_SAVE_MS, readDraft, switchDraft, writeDraft } from './composerDraft.ts';
import { ModeMenu, ModePill, nextMode } from './Modes.tsx';
import { SlashMenu, slashOptionId, useSkills } from './SlashMenu.tsx';

export interface ComposerImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
}

const IMG_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 5;
const MAX_BYTES = 10 * 1024 * 1024;

function readImage(f: File): Promise<ComposerImage> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () =>
      resolve({ mimeType: f.type as ComposerImage['mimeType'], data: String(r.result).split(',')[1] ?? '' });
    r.readAsDataURL(f);
  });
}

export interface ComposerHandle {
  focus: (placeholder?: string) => void;
  /** Replace the text (an example task), caret at the end. */
  fill: (text: string) => void;
}

/**
 * The composer under every chat: text, approval-mode pill (ag-mode, ⇧⇥), agent · model · effort pill,
 * and one send (⏎) / stop (esc) slot. Only a draft adds the header strip.
 */
export const Composer = forwardRef<
  ComposerHandle,
  {
    placeholder: string;
    mode: ApprovalMode;
    info: AgentBackendInfo | undefined;
    provider: ProviderId;
    working: boolean;
    disabled?: boolean;
    /** Why attach, skills and permission mode are locked in place. */
    controlsLocked?: string | undefined;
    modePending?: boolean;
    picker: ReactNode;
    /** A strip above the text (the draft chat's "Where": project and workspace). */
    header?: ReactNode;
    /** Why sending is not possible yet (e.g. no project chosen); typing still works. */
    blocked?: string | undefined;
    /**
     * Keeps unsent text under this key (a session id, or "new:<repoId>" for the draft chat) so it survives
     * the composer being redrawn, another chat being opened, or the app reloading. Cleared on send.
     */
    draftKey?: string;
    /** Called as the text changes (a draft with text is kept when the user looks elsewhere). */
    onText?: (text: string) => void;
    /** Escape in an empty box (the draft chat discards itself). */
    onEscapeEmpty?: () => void;
    /** Set to let the user attach images (button, paste, drop); onSend then gets them as 2nd argument. */
    attach?: boolean;
    onSend: (text: string, images?: ComposerImage[]) => Promise<boolean> | boolean;
    onStop?: () => void;
    onMode: (m: ApprovalMode) => void;
  }
>(function Composer(p, ref) {
  const [text, setText] = useState(() => readDraft(p.draftKey));
  const onText = p.onText;
  // biome-ignore lint/correctness/useExhaustiveDependencies: report text changes only
  useEffect(() => onText?.(text), [text]);
  // Unsent text is saved per conversation once typing pauses, and right away when the composer goes or the
  // window closes. `latest` / `draftKey` let a send that outlives this composer still clear what it sent.
  const latest = useRef(text);
  latest.current = text;
  const draftKey = useRef(p.draftKey);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    writeDraft(draftKey.current, latest.current);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: save on text changes only
  useEffect(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, DRAFT_SAVE_MS);
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once; flush reads refs
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (saveTimer.current) flush();
    };
  }, []);
  // The key changed under a mounted composer (the new-session draft picked another repository).
  useLayoutEffect(() => {
    if (draftKey.current === p.draftKey) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const next = switchDraft(draftKey.current, p.draftKey, latest.current);
    draftKey.current = p.draftKey;
    latest.current = next;
    setText(next);
  }, [p.draftKey]);
  // Mode menu: outside click and Escape close it; the pill and the menu share the wrapper.
  const modeMenu = usePopover<HTMLSpanElement>();
  // A `/word` at the caret (start of the box or after a space) lists the skills this agent can use
  // (esc hides it until the text changes). Picked skills show as chips drawn behind the textarea.
  const skills = useSkills();
  const [caret, setCaret] = useState(() => text.length);
  const trig = slashTrigger(text, caret);
  const [slashOff, setSlashOff] = useState<string | null>(null);
  const [slashAt, setSlashAt] = useState(0);
  const matches = trig && slashOff !== text ? slashMatches(skills, p.provider, trig.query) : null;
  // Mid-sentence, a slash that matches nothing (a path, "x /y") gets no "no skill matches" pop-up.
  const slashItems = matches && (matches.length || trig?.start === 0 || trig?.query === '') ? matches : null;
  const slashListId = useId();
  const activeSlash = Math.min(slashAt, (slashItems?.length ?? 0) - 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: back to the first match as the query changes
  useEffect(() => setSlashAt(0), [trig?.query, trig?.start]);
  const known = useMemo(() => skillNames(skills, p.provider), [skills, p.provider]);
  const tokens = useMemo(() => skillTokens(text, known), [text, known]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  // Where the caret goes after an edit made here (applied once React has written the new value).
  const nextCaret = useRef<number | null>(null);
  const edit = (e: TextEdit) => {
    const el = ta.current;
    el?.focus();
    if (e.text === text) {
      el?.setSelectionRange(e.caret, e.caret);
    } else {
      nextCaret.current = e.caret;
      setText(e.text);
    }
    setCaret(e.caret);
  };
  const readCaret = () => {
    const el = ta.current;
    if (el) setCaret(el.selectionEnd);
  };
  const pickSkill = (s: (typeof skills)[number]) => {
    const t = slashTrigger(text, caret);
    if (t) edit(applySkill(text, t, caret, skillInsert(s, p.provider)));
  };
  const [ph, setPh] = useState<string | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const [imgs, setImgs] = useState<ComposerImage[]>([]);
  const [imgErr, setImgErr] = useState('');
  const addFiles = async (files: File[]) => {
    if (!p.attach || p.controlsLocked) return;
    const ok = files.filter((f) => IMG_TYPES.includes(f.type));
    if (!ok.length) return;
    if (ok.some((f) => f.size > MAX_BYTES)) setImgErr('Images must be under 10 MB');
    else setImgErr('');
    const fit = ok.filter((f) => f.size <= MAX_BYTES);
    const read = await Promise.all(fit.map(readImage));
    setImgs((cur) => [...cur, ...read].slice(0, MAX_IMAGES));
  };
  useImperativeHandle(ref, () => ({
    focus: (placeholder) => {
      if (placeholder) setPh(placeholder);
      ta.current?.focus();
    },
    fill: (t) => edit({ text: t, caret: t.length }),
  }));
  // The chip layer lies exactly under the textarea's text: same box, same scroll.
  const syncMirror = () => {
    const el = ta.current;
    const m = mirror.current;
    if (!el || !m) return;
    m.style.width = `${el.clientWidth}px`;
    m.style.height = `${el.clientHeight}px`;
    m.scrollTop = el.scrollTop;
  };
  // Grow with the text (up to ~40% of the window), back to one line after sending.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the text changes
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, Math.max(120, window.innerHeight * 0.4))}px`;
    if (nextCaret.current !== null && document.activeElement === el) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
    }
    nextCaret.current = null;
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-align after the text or its chips change
  useLayoutEffect(syncMirror, [text, tokens]);
  const hasTokens = tokens.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: watch the box only while chips are drawn
  useEffect(() => {
    const el = ta.current;
    if (!hasTokens || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncMirror);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTokens]);
  // Optimistic send: the box empties at once and the chat shows the message as pending. `onSend` resolves
  // false when it did not go out (RPC error, timeout, lost socket): the text comes back below anything
  // typed meanwhile, and the chat keeps the failed send with Retry.
  const send = () => {
    const t = text.trim();
    if (!t || p.disabled || p.blocked || p.modePending) return;
    const images = imgs.length ? imgs : undefined;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    latest.current = '';
    writeDraft(draftKey.current, '');
    setText('');
    setCaret(0);
    setImgs((current) => current.filter((image) => !imgs.includes(image)));
    setPh(null);
    void Promise.resolve()
      .then(() => p.onSend(t, images))
      .then((ok) => {
        if (ok !== false) return;
        const next = restoreDraft(latest.current, t);
        latest.current = next;
        writeDraft(draftKey.current, next);
        setText(next);
        setCaret(next.length);
        ta.current?.focus();
      });
  };
  return (
    <div
      className="cmp ag-cmp rel"
      data-testid="composer"
      onDragOver={(e) => p.attach && e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        if (!p.attach || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {imgs.length > 0 && (
        <div className="ag-attach" data-testid="attachments">
          {imgs.map((im, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: attachments have no id
            <span key={i} className="rel">
              <img alt="attachment" src={`data:${im.mimeType};base64,${im.data}`} />
              <button
                type="button"
                title="Remove"
                aria-label="Remove image"
                onClick={() => setImgs((c) => c.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {p.header && <div className="ag-cmp-hd">{p.header}</div>}
      {imgErr && <div className="xs t2 ag-attach-err">{imgErr}</div>}
      {slashItems && (
        <SlashMenu
          id={slashListId}
          items={slashItems}
          provider={p.provider}
          active={activeSlash}
          onPick={pickSkill}
          onHover={setSlashAt}
        />
      )}
      <div className={`ag-cmp-field${hasTokens ? ' has-tok' : ''}`}>
        {hasTokens && <TokenLayer ref={mirror} text={text} tokens={tokens} />}
        <textarea
          ref={ta}
          placeholder={ph ?? p.placeholder}
          value={text}
          rows={1}
          disabled={p.disabled}
          role="combobox"
          aria-label="Message"
          aria-autocomplete="list"
          aria-expanded={slashItems !== null}
          aria-controls={slashItems ? slashListId : undefined}
          aria-activedescendant={activeSlash >= 0 ? slashOptionId(slashListId, activeSlash) : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionEnd);
          }}
          onSelect={readCaret}
          onScroll={syncMirror}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
            if (p.attach && files.length) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (slashItems?.length) {
              const n = slashItems.length;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setSlashAt((i) => (Math.min(i, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                return;
              }
              if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
                e.preventDefault();
                const s = slashItems[activeSlash];
                if (s) pickSkill(s);
                return;
              }
            }
            if (slashItems && e.key === 'Escape') {
              e.preventDefault();
              setSlashOff(text);
              return;
            }
            if (e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey) {
              const el = e.currentTarget;
              const cut =
                el.selectionStart === el.selectionEnd ? backspaceToken(text, el.selectionEnd, known) : null;
              if (cut) {
                e.preventDefault();
                edit(cut);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              send();
            } else if (e.key === 'Tab' && e.shiftKey) {
              e.preventDefault();
              if (!p.controlsLocked && !p.modePending) {
                p.onMode(nextMode(p.mode, p.info));
              }
            } else if (e.key === 'Escape' && p.working && p.onStop) {
              e.preventDefault();
              p.onStop();
            } else if (
              e.key === 'Escape' &&
              !text &&
              p.onEscapeEmpty &&
              !document.querySelector('.cmp .pop')
            ) {
              e.preventDefault();
              p.onEscapeEmpty();
            }
          }}
        />
      </div>
      <div className="ft">
        {p.attach ? (
          <>
            <input
              ref={fileIn}
              type="file"
              accept={IMG_TYPES.join(',')}
              multiple
              hidden
              onChange={(e) => {
                void addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <IconButton
              icon="clip"
              label="Attach image"
              size="s"
              ghost
              disabled={!!p.controlsLocked}
              className={p.controlsLocked ? 'ag-locked' : undefined}
              title={p.controlsLocked ?? 'Attach image'}
              data-testid="attach"
              onClick={() => fileIn.current?.click()}
            />
          </>
        ) : (
          <span
            className="btn icon sm ghost ag-attach-off ag-locked"
            title={p.controlsLocked ?? 'Attachments are not available in this composer'}
          >
            <Icon name="clip" size="s" />
          </span>
        )}
        <IconButton
          icon="slash"
          label="Skills"
          title={p.controlsLocked ?? 'Skills (type / in the box)'}
          size="s"
          ghost
          disabled={!!p.controlsLocked}
          className={p.controlsLocked ? 'ag-locked' : undefined}
          data-testid="slash-btn"
          // Keep the text: a `/` goes in at the caret (as its own word) and the menu opens there.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setSlashOff(null);
            const el = ta.current;
            const from = el ? el.selectionStart : text.length;
            const to = el ? el.selectionEnd : text.length;
            edit(insertSlash(text, from, to));
          }}
        />
        {p.picker}
        <span ref={modeMenu.ref} className="row">
          <ModePill
            mode={p.mode}
            pending={p.modePending}
            lockedReason={p.controlsLocked}
            open={modeMenu.open}
            onClick={modeMenu.toggle}
          />
          {modeMenu.open && !p.controlsLocked && (
            <ModeMenu
              cur={p.mode}
              info={p.info}
              provider={p.provider}
              onPick={(m) => {
                modeMenu.setOpen(false);
                p.onMode(m);
              }}
              onClose={() => modeMenu.setOpen(false)}
            />
          )}
        </span>
        <span className="sp" />
        {p.blocked && (
          <span className="xs t3 ag-send-hint" role="status">
            {p.blocked}
          </span>
        )}
        {composerButton(p.working, text, !!p.onStop) === 'stop' ? (
          <button type="button" className="stopb" title="Stop (esc)" onClick={p.onStop} data-testid="stop">
            <i />
          </button>
        ) : (
          <button
            type="button"
            className={`send${text.trim() && !p.disabled && !p.blocked && !p.modePending ? '' : ' off'}`}
            disabled={p.disabled || !!p.blocked || p.modePending || !text.trim()}
            title={p.blocked ?? p.controlsLocked ?? 'Send (⏎)'}
            onClick={send}
            data-testid="send"
          >
            <Icon name="send" size="s" />
          </button>
        )}
      </div>
    </div>
  );
});

/**
 * The chip layer behind the textarea: the same text in the same box, with skill tokens marked. The
 * textarea's own text turns transparent over it (only while there is a token), so the chips show
 * through while typing, the caret and selection stay the textarea's.
 */
const TokenLayer = forwardRef<HTMLDivElement, { text: string; tokens: SkillToken[] }>(function TokenLayer(
  { text, tokens },
  ref,
) {
  return (
    <div ref={ref} className="ag-cmp-mirror" aria-hidden="true" data-testid="composer-tokens">
      {splitTokens(text, tokens).map((part, i) =>
        part.token ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are redrawn from the text each time
          <mark key={i} className="ag-skill-tok">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
      {/* A final newline needs a character after it to take up its line, as in the textarea. */}
      {'​'}
    </div>
  );
});
