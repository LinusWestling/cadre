import { defaultShell } from './pty.ts';

/** Use the same login environment as the drawer. The PTY exits with the foreground command's status. */
export function commandShell(
  argv: string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === 'win32') {
    const [executable, ...args] = argv;
    const windowsArgv = [executable === 'npm' ? 'npm.cmd' : (executable ?? ''), ...args];
    const words = windowsArgv.map((arg) => `'${arg.replaceAll("'", "''")}'`).join(' ');
    const script = `try { & ${words}; if ($?) { exit 0 }; if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 } catch { Write-Error $_; exit 1 }`;
    return {
      command: 'powershell.exe',
      args: ['-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    };
  }
  const { command } = defaultShell();
  const words = argv.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
  // fish single quotes escape a literal backslash, unlike POSIX single quotes.
  const line = /(?:^|\/)fish$/.test(command)
    ? argv.map((arg) => `'${arg.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`).join(' ')
    : words;
  return { command, args: ['-l', '-i', '-c', `exec ${line}`] };
}
