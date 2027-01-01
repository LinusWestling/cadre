import { type ReactNode, useEffect, useId, useRef } from 'react';
import { Pane } from './Pane.tsx';

export function SetupPanel({
  title,
  description,
  footer,
  children,
}: {
  title: string;
  description: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // Never pull focus behind a modal that covers the panel: the modal owns it.
  useEffect(() => {
    const h = heading.current;
    const modals = h ? [...document.querySelectorAll('[aria-modal="true"]')] : [];
    if (h && modals.every((m) => m.contains(h))) h.focus({ preventScroll: true });
  }, []);
  return (
    <div className="setup-layout">
      <Pane className="setup-panel" aria-labelledby={titleId}>
        <header className="stack gap-2">
          <h1 id={titleId} className="xxl" tabIndex={-1} ref={heading}>
            {title}
          </h1>
          <div className="t2">{description}</div>
        </header>
        <div className="setup-content">{children}</div>
        {footer && <footer className="setup-footer">{footer}</footer>}
      </Pane>
    </div>
  );
}
