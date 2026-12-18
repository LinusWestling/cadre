import { type ReactNode, useEffect, useId, useRef } from 'react';

export function SetupPanel({
  title,
  description,
  step,
  footer,
  children,
}: {
  title: string;
  description: ReactNode;
  step?: 'project' | 'agent' | undefined;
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
      {step && (
        <ol className="steps2" aria-label="Setup steps">
          <li
            className={step === 'project' ? 'on' : 'done'}
            aria-current={step === 'project' ? 'step' : undefined}
          >
            <i aria-hidden>{step === 'project' ? '1' : '✓'}</i> Project
          </li>
          <li className={step === 'agent' ? 'on' : ''} aria-current={step === 'agent' ? 'step' : undefined}>
            <i aria-hidden>2</i> Agent
          </li>
        </ol>
      )}
      <section className="panel setup-panel" aria-labelledby={titleId}>
        <header className="stack gap-2">
          <h1 id={titleId} className="xxl" tabIndex={-1} ref={heading}>
            {title}
          </h1>
          <div className="t2">{description}</div>
        </header>
        <div className="setup-content">{children}</div>
        {footer && <footer className="setup-footer">{footer}</footer>}
      </section>
    </div>
  );
}
