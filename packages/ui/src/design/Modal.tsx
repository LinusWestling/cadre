import { type ReactNode, useId } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './controls.tsx';
import { useEscape } from './hooks/useEscape.ts';
import { Icon } from './Icon.tsx';
import { Glyph } from './layout.tsx';
import { type Origin, useReveal } from './motion.ts';

/** How the header glyph shows: a bare icon, or a 36px tile in the accent, warn or bad colour. */
export type GlyphTone = 'plain' | 'accent' | 'warn' | 'bad';

/**
 * Centered dialog on the veil. Escape or a click on the backdrop closes it. Focus moving in, the Tab
 * trap and focus return are global (`useDialogFocus`), so this adds none of its own.
 * `size` s/m/l/xl = 460/520/580/640 px; `width` overrides it. `danger` is short for `glyphTone="bad"`.
 * `bare`: the children fill the dialog (no header, body padding or footer; `title` is only its
 * accessible name).
 * `lead` is header content before the title when one glyph is not enough (e.g. two avatars).
 * `actions` is header content after the title, in the top right (Copy, Archive …): it stays out of the
 * footer, which keeps only the dialog's own confirm and cancel buttons.
 */
export function Modal({
  title,
  origin,
  glyph,
  glyphTone = 'plain',
  lead,
  danger,
  size = 'm',
  width,
  onClose,
  children,
  footer,
  actions,
  closeButton,
  bare,
  className,
  testId = 'modal',
}: {
  title: ReactNode;
  origin?: Origin | null | undefined;
  glyph?: string;
  glyphTone?: GlyphTone;
  lead?: ReactNode;
  danger?: boolean;
  size?: 's' | 'm' | 'l' | 'xl';
  width?: number;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Top-right header controls; the footer keeps the confirm and cancel buttons. */
  actions?: ReactNode;
  closeButton?: boolean;
  bare?: boolean;
  /** Extra class on the `.modal` box, for an area's own layout inside it. */
  className?: string;
  testId?: string;
}) {
  useEscape(onClose);
  const reveal = useReveal(origin);
  const titleId = useId();
  const tone = danger ? 'bad' : glyphTone;
  const dialog = (
    <div
      className="veil"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      data-testid={testId}
      role="dialog"
      aria-modal="true"
      aria-labelledby={bare ? undefined : titleId}
      aria-label={bare && typeof title === 'string' ? title : undefined}
    >
      <div
        ref={reveal}
        className={`modal w-${size}${className ? ` ${className}` : ''}`}
        style={width === undefined ? undefined : { width }}
      >
        {bare ? (
          children
        ) : (
          <>
            <div className="hd">
              {glyph &&
                (tone === 'plain' ? (
                  <Icon name={glyph} />
                ) : (
                  <Glyph icon={glyph} tone={tone === 'accent' ? undefined : tone} size="l" />
                ))}
              {lead}
              <span className="ttl" id={titleId}>
                {title}
              </span>
              {(actions || closeButton) && <span className="sp" />}
              {actions}
              {closeButton && <IconButton icon="x" label="Close" size="s" ghost onClick={onClose} />}
            </div>
            <div className="bd">{children}</div>
            {footer && <div className="ft">{footer}</div>}
          </>
        )}
      </div>
    </div>
  );
  return origin !== undefined && typeof document !== 'undefined'
    ? createPortal(dialog, document.querySelector('.win.app') ?? document.body)
    : dialog;
}

/**
 * Yes/no question: glyph tile, one paragraph, Cancel and the confirm button. While `busy` both
 * buttons are disabled and Escape / backdrop do nothing. Use confirmDisabled to keep Cancel available.
 * `origin` as in `Modal`: `null` lays it over the whole window from inside something that scrolls.
 */
export function ConfirmModal({
  title,
  origin,
  body,
  glyph,
  glyphTone = 'accent',
  confirmLabel,
  danger,
  busy,
  confirmDisabled,
  onConfirm,
  onCancel,
  testId,
  confirmTestId,
}: {
  title: ReactNode;
  origin?: Origin | null | undefined;
  body: ReactNode;
  glyph?: string;
  glyphTone?: Exclude<GlyphTone, 'plain'>;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
  confirmTestId?: string;
}) {
  return (
    <Modal
      title={title}
      origin={origin}
      glyph={glyph}
      glyphTone={glyphTone}
      size="s"
      onClose={() => {
        if (!busy) onCancel();
      }}
      testId={testId}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger' : 'pri'}`}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
            data-testid={confirmTestId}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="t2 sm">{body}</div>
    </Modal>
  );
}
