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
    'pgrep -f vite -n | xargs /bin/kill',
    'pgrep -f vite -n',
    'kill $(pgrep -f vite -n)',
    'pids="$(pgrep -f "vite dev" -n)"; kill $pids',
    'echo "a $(date) b"; pkill vite -n',
    'echo "$(echo "(x)")"; pkill vite -n',
    'env A=1 pkill -f vite -n',
    'sudo --user root pkill -f vite -n',
    'sudo --user=root pkill -f vite -n',
    'sudo --login pkill -f vite -n',
    'timeout --signal KILL 5 pkill -f vite -n',
    'env -uCOLUMNS pkill -f vite -n',
    'env -u COLUMNS pkill -f vite -n',
    'sudo -u root timeout 5 pkill -f vite -n',
    'pgrep -f "$(printf vite)" -n',
    'pkill -f $(cat name) -n',
    'pkill -f `cat name` -n',
    "echo '<<EOF'\npkill -f vite -n",
    '# see <<EOF\npkill -f vite -n',
    '(sleep 1; pkill vite -n) && ls',
    'sudo -n pkill -f vite -n',
    'echo vite | xargs pkill -f vite -n',
    'bash -lc "sleep 1; pkill -f vite -n"',
    '>/dev/null pkill -f vite -n',
    'pkill -f vite &>/dev/null -n',
    "cat > a <<'EOF'\nEOF\npkill -f vite -n\ncat > b <<'EOF'\nEOF",
    "cat > a <<'E'\ntext\nE\npkill -f vite -n",
    'cat <<< "x"\npkill -f vite -n',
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
    'pkill -n -f vite > -log',
    'sudo --user root pkill -n -f vite',
    'sudo --user root ls -n',
    'pgrep -f >"$(mktemp)" -n vite',
    'pgrep -n -f vite; kill -0 "$pid"',
    'bash -c "pkill -n -f vite"',
    'bash script.sh -n',
    "env printf '%s\\n' pgrep vite -n",
    "cat <<'A' <<'B'\nx\nA\npgrep -f vite -n\nB\nls",
    'cat <<-EOF\n\tpkill vite -n\n\tEOF',
    'echo $((1 + 2)) -n',
    'echo "see pkill vite -n"',
    'git commit -m "$(cat <<\'EOF\'\nNo more (pkill -f "vite" -n)\nEOF\n)"',
    "cat <<'END-TEXT'\npkill -f vite -n\nEND-TEXT",
    'pkill "',
    'pkill $(',
    'git commit -m "pkill vite -n"',
    "cat > a.md <<'E'\npkill vite -n\nE\nls",
    'ls # pkill vite -n',
    'man pkill -n',
    'kill 123',
    '',
  ])('lets %s run', (command) => {
    expect(mac(command)).toBeUndefined();
  });

  it('reads a command that carries a large file quickly', () => {
    const started = performance.now();
    for (const body of ['<<E\n'.repeat(50_000), `<<E\n${' \n '.repeat(100_000)}`, `"${'x'.repeat(500_000)}`])
      mac(`pkill x ${body}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    'sudo',
    'sudo -n',
    'sudo -u root',
    'sudo -uroot',
    'sudo --user root',
    'sudo --user=root',
    'sudo --non-interactive',
    'sudo -D /tmp',
    'gtimeout --verbose 5',
    'sudo -u root -n env A=1',
    'env',
    'env -i',
    'env -u A',
    'env -uA B=1',
    'env --unset A',
    'env --ignore-environment A=1',
    'timeout 5',
    'timeout 0.5s',
    'timeout -k 1 5',
    'timeout -s KILL 5',
    'timeout --verbose 5',
    'timeout --kill-after 1 5',
    'timeout --kill-after=1 5',
    'timeout --signal KILL 5',
    'timeout --foreground --signal KILL 5',
    'xargs',
    'xargs -n 1',
    'xargs -n1 -I {}',
    'xargs -0',
    'nohup',
    'time -p',
    'exec -a x',
    'command',
  ])('reads the command behind "%s"', (wrapper) => {
    for (const tool of ['pkill', 'pgrep', '/usr/bin/pkill']) {
      expect(mac(`${wrapper} ${tool} -f vite -n`)).toBeDefined();
      expect(mac(`${wrapper} ${tool} -n -f vite`)).toBeUndefined();
    }
    expect(mac(`${wrapper} echo pkill vite -n`)).toBeUndefined();
  });

  it('is fine on Linux, where options count anywhere', () => {
    expect(unsafeKill('pkill -f vite -n', 'linux')).toBeUndefined();
  });
});
