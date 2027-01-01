import { describe, expect, it } from 'vitest';
import {
  beginPreviewLookup,
  cancelPreview,
  dirOf,
  locateStep,
  PREVIEW_SCHEME,
  peekPreview,
  pendingPreview,
  previewOrigin,
  previewPath,
  replacePreview,
  repoRelative,
  requestPreview,
  takePreview,
} from './previewLink.ts';

describe('preview: links', () => {
  it('recognises the scheme', () => {
    expect(PREVIEW_SCHEME.test('preview:docs/a.html')).toBe(true);
    expect(PREVIEW_SCHEME.test('https://x/preview:a')).toBe(false);
  });
  it('extracts relative, absolute and encoded paths', () => {
    expect(previewPath('preview:docs/ui-rework/wireframe.html')).toBe('docs/ui-rework/wireframe.html');
    expect(previewPath('preview:///Users/me/r/a.html')).toBe('/Users/me/r/a.html');
    expect(previewPath('preview:/Users/me/r/a.html')).toBe('/Users/me/r/a.html');
    expect(previewPath('preview:docs/my%20f.html')).toBe('docs/my f.html');
    expect(previewPath('preview:docs/100%.html')).toBe('docs/100%.html');
  });
  it('makes absolute paths inside the repo relative', () => {
    expect(repoRelative('/Users/me/r/docs/a.html', '/Users/me/r')).toBe('docs/a.html');
    expect(repoRelative('/Users/me/r/docs/a.html', '/Users/me/r/')).toBe('docs/a.html');
    expect(repoRelative('./docs/a.html', '/Users/me/r')).toBe('docs/a.html');
    expect(repoRelative('/elsewhere/a.html', '/Users/me/r')).toBe('/elsewhere/a.html');
  });
  it('holds a request until taken', () => {
    requestPreview('preview:docs/a.html');
    expect(peekPreview()).toBe('docs/a.html');
    expect(takePreview()).toBe('docs/a.html');
    expect(takePreview()).toBeNull();
  });
});

describe('locating a file in another repository', () => {
  const found = (repoId: string | null) => ({ abs: '/Users/me/outer/app/docs/a.png', repoId });
  it('misses when nothing has the file', () => {
    expect(locateStep(null, 'r1')).toEqual({ do: 'missing' });
  });
  it('knows when the file is in the open repository after all', () => {
    expect(locateStep(found('r1'), 'r1')).toEqual({ do: 'here' });
  });
  it('switches to a known repository', () => {
    expect(locateStep(found('r2'), 'r1')).toEqual({ do: 'switch-known', repoId: 'r2' });
  });
  it('opens an unknown repository on desktop', () => {
    expect(locateStep(found(null), 'r1')).toEqual({
      do: 'open-folder',
      folder: '/Users/me/outer/app/docs',
    });
  });
  it('replaces a waiting request only while one waits', () => {
    expect(takePreview()).toBeNull();
    replacePreview('/x');
    expect(peekPreview()).toBeNull();
    requestPreview('preview:a.png');
    replacePreview('/abs/a.png');
    expect(takePreview()).toBe('/abs/a.png');
  });
  it('dirOf handles root files', () => {
    expect(dirOf('/a.png')).toBe('/');
  });
});

it('keeps the click through path resolution and clears it on a competing request, lookup or take', () => {
  const origin = { left: 10, top: 15, width: 20, height: 30 };
  requestPreview('foo', origin);
  replacePreview('/repo/foo');
  expect(previewOrigin()).toBe(origin);
  expect(takePreview()).toBe('/repo/foo');
  expect(previewOrigin()).toBeUndefined();
  requestPreview('foo', origin);
  requestPreview('bar');
  expect(previewOrigin()).toBeUndefined();
  requestPreview('bar', null);
  expect(previewOrigin()).toBeNull();
  beginPreviewLookup();
  expect(previewOrigin()).toBeUndefined();
});

it('drops late file and repository replies after returning to the chat', () => {
  const current = beginPreviewLookup();
  cancelPreview();
  expect(current()).toBe(false);

  requestPreview('docs/map.html');
  const redirect = replacePreview('/outer/app/docs/map.html');
  cancelPreview();
  expect(pendingPreview()).toBeNull();
  expect(takePreview(redirect)).toBeNull();
});

it('ignores a stale pointer lookup when the same path is requested from the keyboard', () => {
  requestPreview('foo', { left: 2, top: 2, width: 8, height: 8 });
  const first = pendingPreview();
  requestPreview('foo', null);
  const second = pendingPreview();
  expect(first).not.toBe(second);
  expect(replacePreview('/stale/foo', first)).toBeNull();
  expect(takePreview(first)).toBeNull();
  expect(pendingPreview()).toEqual({ target: 'foo', origin: null });
  const redirect = replacePreview('/repo/foo', second);
  expect(takePreview(second)).toBeNull();
  expect(takePreview(redirect)).toBe('/repo/foo');
});
