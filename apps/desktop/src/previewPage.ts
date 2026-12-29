/// <reference lib="dom" />
// biome-ignore-all lint/performance/useDomNodeTextContent: Only rendered text belongs in the agent response.
import type { PreviewStep } from '@aieditor/shared';

// These functions are serialized into separate Chromium frames. Keep them self-contained.
// Only the trusted top page measures the iframe. Never accept coordinates from the website.
export function previewBounds(zoom: number) {
  const frames = document.querySelectorAll<HTMLIFrameElement>('iframe[data-testid="dev-frame"]');
  const frame = frames[0];
  if (!frame) return 'Open Preview → Dev server and select a running server.';
  if (frames.length !== 1) return 'Multiple preview frames are open. Show one Dev server.';
  if (!frame.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    return 'Preview is hidden. Bring Dev server into view.';
  if (frame.dataset.phase === 'failed') return 'Preview failed to load. Retry the connection.';
  if (frame.dataset.phase && frame.dataset.phase !== 'ready') return 'Loading preview';
  const clipped = 'Preview is clipped or too small. Enlarge the panel and try again.';
  const covered = 'Preview is covered. Dismiss overlays or finish resizing before retrying.';
  const { left, top, right, bottom } = frame.getBoundingClientRect();
  const x = Math.ceil(left),
    y = Math.ceil(top);
  const width = Math.floor(right) - x,
    height = Math.floor(bottom) - y;
  if (width < 2 || height < 2 || x < 0 || y < 0 || right > innerWidth || bottom > innerHeight) return clipped;
  // Reject clipped views and overlays (including pointer-transparent toasts).
  // Sample the edges away from the rounded corners of the device bezel.
  const cx = x + width / 2,
    cy = y + height / 2;
  for (const [px, py] of [
    [cx, cy],
    [x + 1, cy],
    [x + width - 1, cy],
    [cx, y + 1],
    [cx, y + height - 1],
  ] as const) {
    if (document.elementFromPoint(px, py) !== frame) return covered;
  }
  for (const other of Array.from(document.body.querySelectorAll('*'))) {
    if (other.contains(frame) || !other.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      continue;
    const rect = other.getBoundingClientRect();
    const l = Math.max(x, rect.left),
      r = Math.min(x + width, rect.right);
    const t = Math.max(y, rect.top),
      b = Math.min(y + height, rect.bottom);
    if (l >= r || t >= b) continue;
    // A backdrop can intersect the frame without covering it. Require positive evidence
    // of paint order. Include pointer-transparent layers in this synchronous hit
    // test, restoring their exact inline style before returning to the event loop.
    const transparent = getComputedStyle(other).pointerEvents === 'none';
    const original = other.getAttribute('style');
    try {
      if (transparent && (other instanceof HTMLElement || other instanceof SVGElement))
        other.style.setProperty('pointer-events', 'auto', 'important');
      const stack = document.elementsFromPoint((l + r) / 2, (t + b) / 2);
      if (stack[0] !== frame || !stack.includes(other)) return covered;
    } finally {
      if (transparent) {
        if (original === null) other.removeAttribute('style');
        else other.setAttribute('style', original);
      }
    }
  }
  // capturePage receives device-independent pixels, while DOM measurements use CSS pixels.
  const rect = {
    x: Math.ceil(left * zoom),
    y: Math.ceil(top * zoom),
    width: Math.floor(right * zoom) - Math.ceil(left * zoom),
    height: Math.floor(bottom * zoom) - Math.ceil(top * zoom),
  };
  if (rect.width < 2 || rect.height < 2) return clipped;
  return { origin: new URL(frame.src).origin, rect, displayScale: devicePixelRatio / zoom };
}

export function previewPage(origin: string, expires: number, step?: PreviewStep, measure = false) {
  if (location.origin !== origin || Date.now() >= expires) return { error: 'Preview changed or expired.' };
  const visible = (el: Element) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getClientRects().length > 0;
  if (step) {
    let matches: Element[];
    try {
      matches = Array.from(document.querySelectorAll(step.selector)).filter(visible);
    } catch {
      return { error: 'Invalid CSS selector.' };
    }
    const el = matches[0];
    if (!el) return { missing: true };
    if (matches.length !== 1 || !(el instanceof HTMLElement))
      return { error: 'Select one visible HTML element.' };
    if (step.action === 'wait') return { done: true };
    if (el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert]'))
      return { error: 'Control is disabled.' };
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !el.contains(hit)) return { error: 'The selected control is covered.' };
    if (measure) return { mark: { left: r.left, top: r.top, width: r.width, height: r.height } };
    if (step.action === 'click') {
      el.click();
    } else {
      if (
        !(
          el instanceof HTMLTextAreaElement ||
          (el instanceof HTMLInputElement &&
            ['text', 'email', 'url', 'tel', 'search', 'number'].includes(el.type))
        ) ||
        el.readOnly
      )
        return { error: 'Choose an editable text input or textarea.' };
      el.focus();
      // Bypass framework instance trackers so controlled inputs receive the edit.
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, step.text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: step.text }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { done: true };
  }
  const controls = [];
  for (const el of Array.from(
    document.querySelectorAll<HTMLElement>('button,a[href],input,textarea,select,[role=button]'),
  )) {
    if (!visible(el)) continue;
    let node: Element | null = el;
    const parts: string[] = [];
    while (node && node !== document.body) {
      if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const index = node.parentElement ? Array.from(node.parentElement.children).indexOf(node) + 1 : 1;
      parts.unshift(`${node.localName}:nth-child(${index})`);
      node = node.parentElement;
    }
    if (node === document.body) parts.unshift('body');
    const selector = parts.join(' > ');
    if (selector.length > 512) continue;
    const label = (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.innerText ||
      el.localName
    )
      .trim()
      .slice(0, 100);
    controls.push({ selector, label });
    if (controls.length >= 50) break;
  }
  return { text: document.body.innerText.slice(0, 4000), controls };
}
