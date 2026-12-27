import { HTTP } from '@aieditor/shared';
import { withSrcdocBase } from './srcdocBase.ts';

export const isChatHtml = (path: string) => /\.html?$/i.test(path);
const MAX_BYTES = 16 * 1024 * 1024;

/** The signed URL stays in the phone app. Never use it as a frame URL, base or referrer. */
export async function readChatHtml(url: string): Promise<string> {
  const grant = new URL(url, location.origin);
  if (
    grant.origin !== location.origin ||
    !grant.pathname.startsWith(HTTP.sessionFiles) ||
    !grant.searchParams.get('s') ||
    !isChatHtml(grant.pathname)
  )
    throw new Error('Invalid HTML file link.');
  const response = await fetch(grant, {
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (
    response.status !== 200 ||
    !response.body ||
    !/^text\/plain(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  )
    throw new Error('Could not open this HTML file. Tap the link to try again.');

  // A proxy can omit Content-Length. Bound the decoded body as it arrives.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error('HTML files must be 16 MB or smaller to open on this device.');
    }
    html += decoder.decode(value, { stream: true });
  }
}

/** Fail closed on a stale daemon, an unexpected redirect or a missing sandbox. */
export function showChatHtml(frame: HTMLIFrameElement, html: string): boolean {
  const doc = frame.contentDocument;
  if (!doc || doc.URL !== new URL(HTTP.chatHtmlFrame, location.origin).href) return false;
  const child = doc.querySelector('iframe');
  if (child?.getAttribute('sandbox') !== 'allow-scripts' || !('srcdoc' in child)) return false;
  // Some engines do not enforce CSP's WebRTC directive yet. Disable the page's constructors
  // before parsing any file markup. The browser sandbox and inherited CSP enforce isolation.
  // CSP stops a link from reaching another document, but Chromium replaces the page with
  // about:blank#blocked in the process. Cancel that default action inside the opaque child.
  // Leave click handlers and native fragment navigation (scroll, :target, hashchange) intact.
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
