import type { ProviderId, SessionSummary } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { HandoffDialog } from './HandoffDialog.tsx';

/** What `requestHandoff` fires; cancelable, so the caller learns whether a host took it. */
export const HANDOFF_EVENT = 'app:handoff';
export interface HandoffEventDetail {
  sessionId: string;
  provider?: ProviderId;
}

/**
 * Opens the handoff dialog (ag-handoff) when something asks for one. Never starts anything
 * by itself (D35): the dialog waits for the user's Start.
 */
export function HandoffHost({
  sessions,
  onStarted,
}: {
  sessions: SessionSummary[];
  onStarted?: (s: SessionSummary) => void;
}) {
  const [open, setOpen] = useState<HandoffEventDetail | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<HandoffEventDetail>).detail;
      if (!d?.sessionId || !sessions.some((s) => s.id === d.sessionId)) return;
      e.preventDefault();
      setOpen(d);
    };
    window.addEventListener(HANDOFF_EVENT, on);
    return () => window.removeEventListener(HANDOFF_EVENT, on);
  }, [sessions]);
  const session = open ? sessions.find((s) => s.id === open.sessionId) : undefined;
  if (!open || !session) return null;
  return (
    <HandoffDialog
      session={session}
      initialProvider={open.provider}
      onClose={() => setOpen(null)}
      onStarted={onStarted}
    />
  );
}

/** Ask for a handoff from anywhere (e.g. a session menu). Returns false when no host handled it. */
export function requestHandoff(detail: HandoffEventDetail): boolean {
  const ev = new CustomEvent(HANDOFF_EVENT, { detail, cancelable: true });
  return !window.dispatchEvent(ev);
}
