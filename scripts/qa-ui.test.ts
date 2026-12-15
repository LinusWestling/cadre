import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain script without types
import { qaUiEnv, stageUi } from './qa-ui.mjs';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'qa-ui-'));
  mkdirSync(path.join(dir, 'dist/assets'), { recursive: true });
  writeFileSync(path.join(dir, 'dist/index.html'), '<html><head><title>x</title></head></html>');
  writeFileSync(path.join(dir, 'dist/assets/app.js'), 'app');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ui = () => path.join(dir, 'seed/.ui');
const read = (f: string) => readFileSync(path.join(ui(), f), 'utf8');

/** The metas the page's script adds when opened on `hostname`. */
function metasOn(hostname: string): { name?: string; content?: string }[] {
  const added: object[] = [];
  const document = { createElement: () => ({}), head: { append: (m: object) => added.push(m) } };
  runInNewContext(read('qa-token.js'), { document, location: { hostname } });
  return added;
}

describe('stageUi', () => {
  it('links the built files and loads the token before the app, again on a second run', () => {
    stageUi(path.join(dir, 'dist'), ui(), 'old');
    stageUi(path.join(dir, 'dist'), ui(), 't"1');
    expect(read('assets/app.js')).toBe('app');
    expect(read('index.html')).toBe(
      '<html><head><script src="/qa-token.js"></script><title>x</title></head></html>',
    );
    expect(metasOn('127.0.0.1')).toEqual([{ name: 'dev-token', content: 't"1' }]);
    expect(metasOn('localhost')).toHaveLength(1);
  });

  it('signs nobody in on a remote page: the phone pairs', () => {
    stageUi(path.join(dir, 'dist'), ui(), 't');
    expect(metasOn('mac.tailnet.ts.net')).toEqual([]);
    expect(read('index.html')).not.toContain('dev-token');
  });

  it('leaves the desktop run on the plain UI', () => {
    expect(qaUiEnv('X', '/ui', true)).toEqual({});
    expect(qaUiEnv('X', '/ui', false)).toEqual({ X_UI_DIR: '/ui' });
  });
});
