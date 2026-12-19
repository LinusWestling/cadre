import { HTTP } from '@aieditor/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readChatHtml, showChatHtml } from './deviceHtml.ts';

const origin = 'https://phone.example';
const url = '/api/session-files/demo.HTM?s=secret';
beforeEach(() => {
  vi.stubGlobal('location', { origin });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('rejects foreign grants, other routes, failed, partial and non-text responses', async () => {
  const fetchFile = vi.fn();
  vi.stubGlobal('fetch', fetchFile);
  for (const path of [
    `https://other.example${url}`,
    '/api/files/demo.html',
    '/api/session-files/secret.txt?s=x',
    '/api/session-files/demo.html',
  ])
    await expect(readChatHtml(path)).rejects.toThrow('Invalid');
  expect(fetchFile).not.toHaveBeenCalled();
  for (const response of [
    new Response('denied', { status: 403 }),
    new Response('partial', { status: 206 }),
    new Response('login', { headers: { 'content-type': 'text/html' } }),
  ]) {
    fetchFile.mockResolvedValueOnce(response);
    await expect(readChatHtml(url)).rejects.toThrow('Could not open');
  }
});

it('stops an oversized response even without a length header', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024 + 1));
    },
    cancel,
  });
  vi.stubGlobal('fetch', async () => new Response(stream, { headers: { 'content-type': 'text/plain' } }));
  await expect(readChatHtml(url)).rejects.toThrow('16 MB');
  expect(cancel).toHaveBeenCalledOnce();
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
