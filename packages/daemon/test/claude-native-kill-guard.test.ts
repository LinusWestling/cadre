import { describe, expect, it } from 'vitest';
import { unsafeKill } from '../src/modules/agents/claude-native/killGuard.ts';

const mac = (command: string) => unsafeKill(command, 'darwin');

describe('pkill with options after its pattern (macOS reads them as patterns)', () => {
  it.each([
    // The two that closed every agent on the owner's computer, 2026-12-31 and 2027-01-01.
    'pkill -f "recordVideo.*" -u $USER 2>/dev/null; pgrep -fl \'film.py\'',
    'pkill -f "$S/mirror" ; pkill -f "http.server 415[12]"; pkill -f "vite/bin/vite.js" -n -f 2>/dev/null; sleep 1',
    'pkill node -9',
    'pkill -TERM -u me vite -f',
    'sleep 1 && sudo /usr/bin/pkill vite -n',
    'if true; then pkill vite -x; fi',
    'X=1 pkill \\\n  vite -n',
    'pgrep -f vite -n | xargs kill',
    'kill $(pgrep -f vite -n)',
    "cat > a <<'E'\ntext\nE\npkill -f vite -n",
  ])('refuses %s', (command) => {
    expect(mac(command)).toMatch(/Put all options before the pattern/);
  });

  it.each([
    'pkill -n -f "vite/bin/vite.js"',
    'pkill -9 -f vite',
    'pkill -SIGKILL -u me -f vite',
    'pkill -fu me vite',
    'pkill -ume vite 2>/dev/null',
    'pkill -f "a -n b"; ls -n',
    'pkill -f -- -n',
    'pkill -f vite || echo -n none',
    'pgrep -f vite -n',
    'git commit -m "pkill vite -n"',
    "cat > a.md <<'E'\npkill vite -n\nE\nls",
    'ls # pkill vite -n',
    'man pkill -n',
    'kill 123',
    '',
  ])('lets %s run', (command) => {
    expect(mac(command)).toBeUndefined();
  });

  it('is fine on Linux, where options count anywhere', () => {
    expect(unsafeKill('pkill -f vite -n', 'linux')).toBeUndefined();
  });
});
