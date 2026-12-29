/// <reference lib="dom" />
import type { WebContents } from 'electron';

// These two functions run only in the trusted top page. No selectors, typed text,
// URLs with credentials or console messages cross into the toolbar.
export function notifyFrame(origin: string, event: string, detail: unknown) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[data-testid="dev-frame"]');
  if (!frame || new URL(frame.src).origin !== origin) return;
  // React disconnects layout effects in a hidden Activity while the iframe keeps loading.
  // Leave the last navigation on that exact frame until its listener or load handler consumes it.
  if (event === 'dev-preview-document' && !['runtime', 'path'].includes((detail as { phase: string }).phase))
    Object.assign(frame, { pendingDocument: detail });
  frame.dispatchEvent(new CustomEvent(event, { detail }));
}

export function observePreview(wc: WebContents) {
  function report(url: string, phase: string, status?: number) {
    if (wc.isDestroyed() || !URL.canParse(url)) return;
    const { origin, pathname } = new URL(url);
    if (!origin.startsWith('http://127.0.0.1:')) return;
    const args = JSON.stringify([
      origin,
      'dev-preview-document',
      { phase, status, path: pathname.slice(0, 320) },
    ]);
    void wc.mainFrame.executeJavaScript(`(${notifyFrame.toString()})(...${args})`).catch(() => {});
  }
  const navigating = new Set<number>();
  wc.on('did-start-navigation', (event) => {
    if (!event.isMainFrame && !event.isSameDocument && event.frame?.parent === wc.mainFrame) {
      navigating.add(event.frame.frameTreeNodeId);
      report(event.url, 'connecting');
    }
  });
  const direct = (pid: number, routing: number) =>
    wc.mainFrame.frames.find((f) => f.processId === pid && f.routingId === routing);
  wc.on('did-frame-navigate', (_event, url, code, _text, main, pid, routing) => {
    const frame = !main && direct(pid, routing);
    if (!frame) return;
    navigating.delete(frame.frameTreeNodeId);
    report(url, code >= 400 ? 'failed' : 'loading', code);
  });
  wc.on('did-navigate-in-page', (_event, url, main, pid, routing) => {
    if (!main && direct(pid, routing)) report(url, 'path');
  });
  wc.on('did-fail-load', (_event, code, _message, url, main, pid, routing) => {
    const frame = !main && direct(pid, routing);
    if (!frame || code === -3) return;
    navigating.delete(frame.frameTreeNodeId);
    report(url, 'failed');
  });
  // An aborted navigation (including HTTP 204) may keep the old document without firing load.
  // Wait until all replacement navigations settle before restoring the retained page.
  wc.on('did-stop-loading', () => {
    if (wc.isDestroyed() || wc.isLoading()) return;
    for (const frame of wc.mainFrame.frames)
      if (navigating.has(frame.frameTreeNodeId)) report(frame.url, 'ready');
    navigating.clear();
  });
  wc.on('console-message', (event) => {
    if (event.level === 'error' && event.frame?.parent === wc.mainFrame && /^Uncaught\b/.test(event.message))
      report(event.frame.url, 'runtime');
  });
}

export interface Mark {
  left: number;
  top: number;
  width: number;
  height: number;
}

// Website geometry is untrusted. Only paint within the iframe rectangle, then
// remove the marker before the next visibility check, action or screenshot.
export async function showTarget(origin: string, mark: Mark, click: boolean) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[data-testid="dev-frame"]');
  if (
    !frame ||
    new URL(frame.src).origin !== origin ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const r = frame.getBoundingClientRect();
  const layer = document.createElement('div');
  layer.className = 'pv-target';
  Object.assign(layer.style, {
    position: 'fixed',
    pointerEvents: 'none',
    overflow: 'hidden',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
  const outline = document.createElement('div');
  const { left, top, width, height } = mark;
  Object.assign(outline.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
  const cursor = document.createElement('span');
  cursor.textContent = '➤';
  cursor.className = click ? 'pv-click' : '';
  outline.append(cursor);
  layer.append(outline);
  document.body.append(layer);
  try {
    await new Promise((resolve) => setTimeout(resolve, 260));
  } finally {
    layer.remove();
  }
}
