import { useEffect, useState } from 'react';
import { useAction } from '../api/action.ts';
import { latest } from '../api/latest.ts';
import { IconButton } from '../design/controls.tsx';

type Text = string | (() => string | Promise<string>);
const copies = latest();

/** Start the clipboard write during the click, even when the full text needs a round trip. */
export async function copyText(source: Text) {
  const current = copies.begin();
  const clipboard = navigator.clipboard;
  if (!clipboard) throw new Error('Clipboard unavailable. Select the text to copy it.');
  const text = typeof source === 'string' ? source : source();
  try {
    if (typeof text === 'string') await clipboard.writeText(text);
    else if (clipboard.write && typeof ClipboardItem !== 'undefined') {
      const body = text.then((value) => {
        if (!current()) throw new Error('Superseded copy');
        return new Blob([value], { type: 'text/plain' });
      });
      await clipboard.write([new ClipboardItem({ 'text/plain': body })]);
    } else {
      const value = await text;
      if (!current()) return false;
      await clipboard.writeText(value);
    }
    return current();
  } catch {
    if (!current()) return false;
    throw new Error('Could not copy. Check clipboard access and try again.');
  }
}

export function CopyButton({ label, text }: { label: string; text: Text }) {
  const [until, setUntil] = useState(0);
  const copied = until > 0;
  const [copy, busy] = useAction(async () => {
    setUntil(0);
    if (await copyText(text)) setUntil(Date.now() + 1500);
  });
  useEffect(() => {
    if (!until) return;
    // A hidden Plan tab suspends effects. Reopening it must not restart the checkmark.
    const timer = setTimeout(() => setUntil(0), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  if (!text) return null;
  return (
    <IconButton
      ghost
      size="s"
      className={copied ? 'copy-text copied' : 'copy-text'}
      label={copied ? 'Copied' : busy ? 'Copying…' : label}
      icon={copied ? 'check' : 'copy'}
      aria-busy={busy}
      disabled={busy}
      onClick={copy}
    />
  );
}
