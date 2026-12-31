import { HTTP } from '@aieditor/shared';
import { withSrcdocBase } from './srcdocBase.ts';

/** Fail closed on a stale daemon, an unexpected redirect or a missing sandbox. `onShown` runs once the page is in. */
export function showChatHtml(frame: HTMLIFrameElement, html: string, onShown?: () => void): boolean {
  const doc = frame.contentDocument;
  if (!doc || doc.URL !== new URL(HTTP.chatHtmlFrame, location.origin).href) return false;
  const child = doc.querySelector('iframe');
  if (child?.getAttribute('sandbox') !== 'allow-scripts' || !('srcdoc' in child)) return false;
  // Some engines do not enforce CSP's WebRTC directive yet. Disable the page's constructors
  // before parsing any file markup. The browser sandbox and inherited CSP enforce isolation.
  // CSP stops a link from reaching another document, but Chromium replaces the page with
  // about:blank#blocked in the process. Cancel that default action inside the opaque child.
  // Leave click handlers and native fragment navigation (scroll, :target, hashchange) intact.
  if (onShown) child.addEventListener('load', onShown, { once: true });
  child.srcdoc = `<!doctype html><meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<script>for (const name of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])
  Object.defineProperty(window, name, {value: undefined, configurable: false, writable: false});
addEventListener('click', event => {
  if (event.defaultPrevented) return;
  const link = event.composedPath().find(node => node instanceof Element && node.matches('a, area'));
  if (!link) return;
  const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
  if (href === null) return;
  try {
    const url = new URL(href, document.baseURI);
    if (url.protocol === 'javascript:') return;
    if (url.href.includes('#') && url.href.split('#')[0] === location.href.split('#')[0]) return;
  } catch {
    // Relative file links cannot resolve against about:srcdoc.
  }
  event.preventDefault();
});</script>${withSrcdocBase(html)}`;
  return true;
}
