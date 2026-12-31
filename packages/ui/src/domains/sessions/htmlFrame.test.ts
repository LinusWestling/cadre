import { HTTP } from '@aieditor/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { showChatHtml } from './htmlFrame.ts';

const origin = 'http://127.0.0.1:4871';
const url = '/api/session-files/demo.HTM?s=secret';
beforeEach(() => {
  vi.stubGlobal('location', { origin });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('only assigns srcdoc to the exact scripts-only sandbox inside the fixed document', () => {
  let sandbox = 'allow-scripts allow-same-origin';
  const child = { srcdoc: '', getAttribute: () => sandbox };
  const doc = { URL: origin + HTTP.chatHtmlFrame, querySelector: () => child };
  const frame = { contentDocument: doc } as unknown as HTMLIFrameElement;
  const html = '<script>demo()</script>';
  expect(showChatHtml(frame, html)).toBe(false);
  sandbox = 'allow-scripts';
  doc.URL = origin + url;
  expect(showChatHtml(frame, html)).toBe(false);
  expect(child.srcdoc).toBe('');
  doc.URL = origin + HTTP.chatHtmlFrame;
  expect(showChatHtml(frame, html)).toBe(true);
  expect(child.srcdoc.endsWith(html)).toBe(true);
  expect(child.srcdoc).not.toContain('secret');
});

it('reports the page as shown when it has loaded, not when it is handed over', () => {
  const child = Object.assign(new EventTarget(), { srcdoc: '', getAttribute: () => 'allow-scripts' });
  const doc = { URL: origin + HTTP.chatHtmlFrame, querySelector: () => child };
  const onShown = vi.fn();
  showChatHtml({ contentDocument: doc } as unknown as HTMLIFrameElement, '<p>Hi</p>', onShown);
  expect(onShown).not.toHaveBeenCalled();
  child.dispatchEvent(new Event('load'));
  child.dispatchEvent(new Event('load'));
  expect(onShown).toHaveBeenCalledTimes(1);
});
