import type { ComponentProps } from 'react';
import { CopyButton } from '../../CopyButton.tsx';
import './messageBubble.css';

/** Reserve the corner up front so finishing a stream or hovering never reflows text. */
export function MessageBubble({
  children,
  copy,
  ...props
}: ComponentProps<'div'> & { copy?: { label: string; text: string } | undefined }) {
  return (
    <div
      {...props}
      data-message=""
      data-chat-copy={copy ? '' : undefined}
      tabIndex={copy ? -1 : undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) delete event.currentTarget.dataset.touchCopy;
      }}
      onPointerUp={(event) => {
        if (!copy || event.pointerType !== 'touch' || !window.getSelection()?.isCollapsed) return;
        if ((event.target as Element).closest('button,a,input,summary,select,textarea')) return;
        event.currentTarget.dataset.touchCopy = '';
        event.currentTarget.focus({ preventScroll: true });
      }}
    >
      {children}
      {copy && <CopyButton {...copy} />}
    </div>
  );
}
