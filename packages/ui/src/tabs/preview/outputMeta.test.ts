import { expect, it, vi } from 'vitest';
import { excerptKey, fetchExcerpt, outputSessionName, selectedExcerpt } from './outputMeta.ts';

it('shows the chat title and uses plain language for a missing title', () => {
  expect(outputSessionName('  Make chart  ')).toBe('Make chart');
  expect(outputSessionName(undefined)).toBe('Unknown chat');
  expect(outputSessionName(' ')).toBe('Unknown chat');
});

it('peeks bounded text sources and invalidates the excerpt on project or file changes', () => {
  const file = {
    id: 'a',
    path: 'x.md',
    repoId: 'repo',
    kind: 'markdown',
    origin: 'agent-output',
    size: 1024,
    mtimeMs: 123,
  } as const;
  const key = excerptKey(file);
  expect(key).toBeTruthy();
  for (const kind of ['html', 'csv', 'text'] as const) {
    const source = { ...file, kind };
    expect(excerptKey(source)).toBeTruthy();
    expect(excerptKey({ ...source, size: 262145 })).toBeUndefined();
  }
  expect(excerptKey({ ...file, kind: 'image' })).toBeUndefined();
  expect(excerptKey({ ...file, size: 262145 })).toBeUndefined();
  expect(excerptKey({ ...file, mtimeMs: 124 })).not.toBe(key);
  const rewritten = { ...file, fileMtimeMs: 222 };
  expect(excerptKey(rewritten)).not.toBe(key);
  expect(selectedExcerpt([rewritten, file], key)).toBe(file);
  expect(selectedExcerpt([rewritten], key)).toBeUndefined();
  expect(selectedExcerpt([{ ...file, kind: 'html' }], undefined)).toBeUndefined();
  expect(excerptKey({ ...file, repoId: 'new' })).not.toBe(key);
});

it('requests a bounded prefix and rejects an output that grew after listing, without consuming its body', async () => {
  const signal = new AbortController().signal;
  const response = new Response('example', {
    status: 206,
    headers: { 'content-range': 'bytes 0-2047/262145' },
  });
  if (!response.body) throw new Error('fixture body missing');
  const read = vi.spyOn(response.body, 'getReader');
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  try {
    await expect(fetchExcerpt('/fixture', signal)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledWith('/fixture', { signal, headers: { Range: 'bytes=0-2047' } });
    expect(read).not.toHaveBeenCalled();
    expect(response.bodyUsed).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
it('handles empty files, partial UTF-8 and a server ignoring Range without reading the full body', async () => {
  const signal = new AbortController().signal;
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('🌱'.repeat(512)));
    },
    cancel,
  });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response('', { headers: { 'content-length': '0' } }))
      .mockResolvedValueOnce(
        new Response('€'.repeat(683), { status: 206, headers: { 'content-range': 'bytes 0-2047/4200' } }),
      )
      .mockResolvedValueOnce(new Response(stream, { headers: { 'content-length': '4096' } })),
  );
  try {
    expect(await fetchExcerpt('/fixture', signal)).toBe('');
    expect(await fetchExcerpt('/fixture', signal)).toBe(`${'€'.repeat(480)}…`);
    expect(await fetchExcerpt('/fixture', signal)).toBe(`${'🌱'.repeat(480)}…`);
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
