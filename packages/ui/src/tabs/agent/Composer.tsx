import { type AgentBackendInfo, type ApprovalMode, type ProviderId, plainText } from '@aieditor/shared';
import {
  forwardRef,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { type Origin, reducedMotion } from '../../design/motion.ts';
import { integrationLinks, removeIntegrationLink } from '../../domains/connectors/references.ts';
import { composerButton } from '../../domains/sessions/composer.ts';
import { fitImages, IMAGE_TYPES, pickImages, readImage } from '../../domains/sessions/images.ts';
import type { PromptImage } from '../../domains/sessions/logic.ts';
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
import { TextArea } from '../../domains/TextArea.tsx';
import {
  clearSentDraft,
  DRAFT_SAVE_MS,
  draftTextChanged,
  imageError,
  prepareImages,
  preparingImages,
  readDraft,
  readDraftImages,
  recoverDraft,
  setImageError,
  switchDraft,
  watchDraftImages,
  watchDraftRecovery,
  writeDraft,
  writeDraftImages,
} from './composerDraft.ts';
import { ModeMenu, ModePill, nextMode } from './Modes.tsx';
import { SlashMenu, slashOptionId, useSkills } from './SlashMenu.tsx';

export type ComposerImage = PromptImage;

export interface ComposerHandle {
  focus: (placeholder?: string) => void;
  sendOrigin: () => Origin | undefined;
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
    /** A recovery action in the send slot when the draft cannot be sent. */
    action?: ReactNode;
    /** Session creation keeps the draft intact until the daemon confirms it. */
    keepDraftUntilSent?: boolean;
    /** A strip above the text (the draft chat's "Where": project and workspace). */
    header?: ReactNode;
    /** Why sending is not possible yet (e.g. no project chosen); typing still works. */
    blocked?: string | undefined;
    /**
     * Keeps unsent text and images under this key (a session id, or "new:<repoId>" for the draft chat) so they
     * survive the composer being redrawn or another chat being opened (the text also a reload). Cleared on send.
     */
    draftKey?: string;
    /** Whether there is anything unsent, text or images (such a draft is kept when the user looks elsewhere). */
    onUnsent?: (unsent: boolean) => void;
    /** Escape in an empty box (the draft chat discards itself). */
    onEscapeEmpty?: () => void;
    /** Set to let the user attach images (button, paste, drop); onSend then gets them as 2nd argument. */
    attach?: boolean;
    measureSend?: boolean;
    onSend: (text: string, images?: ComposerImage[], origin?: Origin) => Promise<boolean> | boolean;
    onStop?: () => void;
    /** Stop was pressed and the agent has not stopped yet. */
    stopping?: boolean;
    onMode: (m: ApprovalMode) => void;
  }
>(function Composer(p, ref) {
  const ownKey = useId();
  const draftKey = p.draftKey ?? ownKey;
  const [text, setText] = useState(() => readDraft(draftKey));
  const links = useMemo(() => integrationLinks(text), [text]);
  const snapshot = () => readDraftImages(draftKey);
  const imgs = useSyncExternalStore(watchDraftImages, snapshot, snapshot);
  const onUnsent = p.onUnsent;
  const preparing = useSyncExternalStore(
    watchDraftImages,
    () => preparingImages(draftKey),
    () => 0,
  );
  const imgErr = useSyncExternalStore(
    watchDraftImages,
    () => imageError(draftKey),
    () => '',
  );
  const unsent = text.length > 0 || imgs.length > 0 || preparing > 0;
  const sendingDraft = useRef(false);
  const [sending, setSending] = useState(false);
  const attachLocked = sending ? 'Sending this message…' : p.controlsLocked;
  const canSend = !sending && !!text.trim() && !p.disabled && !p.blocked && !p.modePending && !preparing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: report changes only
  useEffect(() => onUnsent?.(unsent), [unsent]);
  // Unsent text is saved per conversation once typing pauses, and right away when the composer goes or the
  // window closes. `latest` / `draft` let a send that outlives this composer still clear what it sent.
  const latest = useRef(text);
  latest.current = text;
  // The draft on screen: the key it is kept under. An image still being read and a send still under way hold on
  // to the draft they began with, which may have moved or left the screen by then.
  const draft = useRef({ key: draftKey });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    writeDraft(draft.current.key, latest.current);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: save on text changes only
  useEffect(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, DRAFT_SAVE_MS);
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once; flush reads refs
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (saveTimer.current) flush();
    };
  }, []);
  // The key changed under a mounted composer (the new-session draft picked another repository).
  useLayoutEffect(() => {
    if (draft.current.key === draftKey) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const next = switchDraft(draft.current.key, draftKey, latest.current);
    if (next.moved) draft.current.key = draftKey;
    else draft.current = { key: draftKey };
    latest.current = next.text;
    setText(next.text);
  }, [draftKey]);
  const showRecoveredDraft = useCallback((recovered: string) => {
    const next = plainText(recovered);
    latest.current = next;
    setText(next);
    setCaret(next.length);
  }, []);
  useLayoutEffect(() => {
    if (p.keepDraftUntilSent) return;
    // A retry that settled while this tab was hidden wrote only the kept draft.
    const stored = readDraft(draftKey);
    if (stored !== latest.current) showRecoveredDraft(stored);
    return watchDraftRecovery(draftKey, () => latest.current, showRecoveredDraft);
  }, [draftKey, p.keepDraftUntilSent, showRecoveredDraft]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tell the failed-send rows about text changes
  useEffect(draftTextChanged, [text]);
  // What the floating menus are placed next to: the skills by the slash or button that opened them, the modes by
  // their pill.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [modeBox, setModeBox] = useState<HTMLSpanElement | null>(null);
  const [modeOpen, setModeOpen] = useState(false);
  // A `/word` at the caret (start of the box or after a space) lists the skills this agent can use
  // (esc hides it until the text changes). Picked skills show as chips drawn behind the textarea.
  const skills = useSkills(!p.controlsLocked);
  const [caret, setCaret] = useState(() => text.length);
  const trig = slashTrigger(text, caret);
  const [slashOff, setSlashOff] = useState<string | null>(null);
  const [slashAt, setSlashAt] = useState(0);
  // Only while typing here: the menu floats in the app window, over whatever else is shown.
  const [typing, setTyping] = useState(false);
  const matches = typing && trig && slashOff !== text ? slashMatches(skills, p.provider, trig.query) : null;
  // Mid-sentence, a slash that matches nothing (a path, "x /y") gets no "no skill matches" pop-up.
  const slashItems = matches && (matches.length || trig?.start === 0 || trig?.query === '') ? matches : null;
  const slashOpen = slashItems !== null;
  const skillsButton = useRef<HTMLButtonElement>(null);
  const [slashMark, setSlashMark] = useState<HTMLSpanElement | null>(null);
  const [byButton, setByButton] = useState(false);
  useEffect(() => {
    if (!slashOpen) setByButton(false);
  }, [slashOpen]);
  const slashFrom = byButton ? skillsButton.current : slashMark;
  const slashListId = useId();
  const activeSlash = Math.min(slashAt, (slashItems?.length ?? 0) - 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: back to the first match as the query changes
  useEffect(() => setSlashAt(0), [trig?.query, trig?.start]);
  const known = useMemo(() => skillNames(skills, p.provider), [skills, p.provider]);
  const tokens = useMemo(() => skillTokens(text, known), [text, known]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const slashLayer = useRef<HTMLDivElement>(null);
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
  const addFiles = (files: File[]) => {
    if (!p.attach || !files.length) return;
    const { key } = draft.current;
    if (sendingDraft.current) {
      setImageError(key, 'Image not attached. Wait for this message to send, then attach it again.');
      return;
    }
    if (p.controlsLocked) return;
    const { take, error } = pickImages(files, readDraftImages(key).length + preparingImages(key));
    return prepareImages(
      key,
      take.map(readImage),
      error,
      take.map((f) => f.name),
    );
  };
  const sendOrigin = () => {
    if (reducedMotion()) return undefined;
    const rect = ta.current?.getBoundingClientRect();
    return rect?.width && rect.height ? rect : undefined;
  };
  useImperativeHandle(ref, () => ({
    sendOrigin,
    focus: (placeholder) => {
      if (placeholder) setPh(placeholder);
      ta.current?.focus();
    },
  }));
  // Both layers follow the textarea's box and scroll position.
  const syncMirror = () => {
    const el = ta.current;
    if (!el) return;
    for (const m of [mirror.current, slashLayer.current]) {
      if (!m) continue;
      m.style.width = `${el.clientWidth}px`;
      m.style.height = `${el.clientHeight}px`;
      m.scrollTop = el.scrollTop;
    }
  };
  // Native field sizing reflows when an inspector opens. Older browsers resize on edits.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the text changes
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    if (!globalThis.CSS?.supports('field-sizing', 'content')) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
    if (nextCaret.current !== null && document.activeElement === el) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
    }
    nextCaret.current = null;
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-align after the text or its chips change
  useLayoutEffect(syncMirror, [text, tokens, slashOpen]);
  const hasTokens = tokens.length > 0;
  const hasMirror = hasTokens || slashOpen;
  // biome-ignore lint/correctness/useExhaustiveDependencies: observe while either layer is mounted
  useEffect(() => {
    const el = ta.current;
    if (!hasMirror || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncMirror);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMirror]);
  // Optimistic send: the box empties at once and the chat shows the message as pending. `onSend` resolves
  // false when it did not go out (RPC error, timeout, lost socket): the text and images come back below anything
  // typed meanwhile, and the chat keeps the failed send with Retry.
  const send = () => {
    const t = text.trim();
    if (
      !canSend ||
      sendingDraft.current ||
      preparingImages(draft.current.key) ||
      imgs !== readDraftImages(draft.current.key)
    )
      return;
    // A failed send can come back next to newer images: nothing is dropped, the user picks what stays.
    const over = fitImages([], imgs).error;
    setImageError(draft.current.key, over);
    if (over) return;
    const images = imgs.length ? imgs : undefined;
    const origin = p.measureSend ? sendOrigin() : undefined;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const d = draft.current;
    const kept = latest.current;
    const clearSent = () => {
      // A kept draft is cleared only while it is still the one stored: a replacement composer may have saved another.
      if (p.keepDraftUntilSent) clearSentDraft(d.key, kept);
      else writeDraft(d.key, '');
      writeDraftImages(
        d.key,
        readDraftImages(d.key).filter((image) => !imgs.includes(image)),
      );
      if (d !== draft.current) return;
      latest.current = '';
      setText('');
      setCaret(0);
      setPh(null);
    };
    if (p.keepDraftUntilSent) {
      sendingDraft.current = true;
      setSending(true);
      writeDraft(d.key, kept);
    } else {
      clearSent();
    }
    void Promise.resolve()
      .then(() => p.onSend(t, images, origin))
      .catch(() => false)
      .then((ok) => {
        if (p.keepDraftUntilSent) {
          sendingDraft.current = false;
          setSending(false);
          if (ok !== false) clearSent();
          else if (d === draft.current) requestAnimationFrame(() => ta.current?.focus());
          return;
        }
        if (ok !== false) return;
        const kept = recoverDraft(d.key, t);
        if (images) writeDraftImages(d.key, [...images, ...readDraftImages(d.key)]);
        if (d !== draft.current) return;
        // A hidden Agent tab retains its composer state after its effects disconnect.
        if (kept !== undefined) showRecoveredDraft(kept);
        ta.current?.focus();
      });
  };
  return (
    <div
      ref={setBox}
      className="cmp ag-cmp rel"
      data-testid="composer"
      onDragOver={(e) => p.attach && e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        if (!p.attach || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {p.header && <div className="ag-cmp-hd">{p.header}</div>}
      {links.length > 0 && (
        <div className="row gap-1 wrap">
          {links.map(([url, label]) => (
            <button
              type="button"
              className="btn sm"
              title={'Remove ' + label}
              key={url}
              onClick={() => {
                const next = removeIntegrationLink(text, url);
                edit({ text: next, caret: next.length });
              }}
            >
              <Icon name="link" size="s" />
              {label} ×
            </button>
          ))}
        </div>
      )}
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
                disabled={sending}
                onClick={() =>
                  writeDraftImages(
                    draft.current.key,
                    imgs.filter((_, j) => j !== i),
                  )
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {preparing > 0 && (
        <div className="ck ag-attach t2" role="status" data-testid="image-progress">
          <Dot tone="run" />
          {preparing === 1 ? 'Preparing image…' : `Preparing ${preparing} images…`}
        </div>
      )}
      {imgErr && <div className="xs t2 ag-attach-err">{imgErr}</div>}
      {slashItems && box && slashFrom && (
        <SlashMenu
          anchor={box}
          from={slashFrom}
          id={slashListId}
          items={slashItems}
          provider={p.provider}
          active={activeSlash}
          onPick={pickSkill}
          onHover={setSlashAt}
          onClose={() => setSlashOff(text)}
        />
      )}
      <div className={`ag-cmp-field${hasTokens ? ' has-tok' : ''}`}>
        {hasTokens && <TokenLayer ref={mirror} text={text} tokens={tokens} />}
        {slashOpen && trig && (
          // The same text in the same box, unseen: where the typed slash is on screen.
          <div ref={slashLayer} className="ag-cmp-mirror ag-slash-layer" aria-hidden="true">
            {text.slice(0, trig.start)}
            <span key={trig.start} ref={setSlashMark}>
              /
            </span>
            {`${text.slice(trig.start + 1)}\u200b`}
          </div>
        )}
        <TextArea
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
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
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
              if (!p.stopping && !e.repeat) p.onStop();
            } else if (e.key === 'Escape' && !unsent && p.onEscapeEmpty) {
              e.preventDefault();
              p.onEscapeEmpty();
            }
          }}
        />
      </div>
      {p.blocked && (
        <span className="xs t3 ag-send-hint" role="status">
          {p.blocked}
        </span>
      )}
      <fieldset className="ft" aria-label="Message controls">
        <div className="ag-cmp-tools">
          <span className="ag-cmp-commands">
            {p.attach ? (
              <>
                <input
                  ref={fileIn}
                  disabled={!!attachLocked}
                  type="file"
                  accept={IMAGE_TYPES.join(',')}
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
                  disabled={!!attachLocked}
                  className={attachLocked ? 'ag-locked' : undefined}
                  title={attachLocked ?? 'Attach image'}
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
              ref={skillsButton}
              icon="slash"
              label="Skills"
              title={p.controlsLocked ?? 'Skills (type / in the box)'}
              size="s"
              ghost
              disabled={!!p.controlsLocked}
              className={p.controlsLocked ? 'ag-locked' : undefined}
              data-testid="slash-btn"
              // Keep the text: a `/` goes in at the caret (as its own word) and the menu opens at this button.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSlashOff(null);
                setByButton(true);
                const el = ta.current;
                const from = el ? el.selectionStart : text.length;
                const to = el ? el.selectionEnd : text.length;
                edit(insertSlash(text, from, to));
              }}
            />
          </span>
          {p.picker}
          <span ref={setModeBox} className="row">
            <ModePill
              mode={p.mode}
              pending={p.modePending}
              lockedReason={p.controlsLocked}
              open={modeOpen}
              onClick={() => setModeOpen((o) => !o)}
            />
            {modeOpen && modeBox && !p.controlsLocked && (
              <ModeMenu
                anchor={modeBox}
                cur={p.mode}
                info={p.info}
                provider={p.provider}
                onPick={(m) => {
                  setModeOpen(false);
                  p.onMode(m);
                }}
                onClose={() => setModeOpen(false)}
              />
            )}
          </span>
        </div>
        {p.action ??
          (composerButton(p.working, text, !!p.onStop) === 'stop' ? (
            <button
              type="button"
              className={`stopb${p.stopping ? ' stopping' : ''}`}
              aria-label={p.stopping ? undefined : 'Stop'}
              aria-busy={p.stopping}
              disabled={p.stopping}
              title={p.stopping ? undefined : 'Stop (esc)'}
              onClick={p.onStop}
              data-testid="stop"
            >
              {p.stopping ? 'Stopping…' : <i />}
            </button>
          ) : (
            <button
              type="button"
              className={`send${canSend ? '' : ' off'}`}
              disabled={!canSend}
              aria-label="Send"
              title={preparing ? 'Preparing images…' : (p.blocked ?? p.controlsLocked ?? 'Send (⏎)')}
              onClick={send}
              data-testid="send"
            >
              <Icon name="send" size="s" />
            </button>
          ))}
      </fieldset>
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
