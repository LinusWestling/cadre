import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { DetectedServer } from './detect.ts';

// Win32_Process exposes the executable and arguments, neither proves where the
// server runs. Read only the current directory from the listener's process
// parameters. Skip inaccessible processes and unknown layouts, never guess a root.
const snapshot = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ListenerDirectory {
  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr h, int kind, [Out] IntPtr[] info, int size, out int used);
  [DllImport("kernel32.dll")]
  static extern bool ReadProcessMemory(IntPtr h, IntPtr address, [Out] byte[] bytes, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")]
  static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);

  static byte[] Read(IntPtr h, IntPtr address, int length) {
    var bytes = new byte[length];
    IntPtr read;
    if (!ReadProcessMemory(h, address, bytes, (IntPtr)length, out read) || read.ToInt64() != length)
      throw new InvalidOperationException();
    return bytes;
  }
  static IntPtr Pointer(byte[] bytes, int offset, int width) {
    return width == 8 ? new IntPtr(BitConverter.ToInt64(bytes, offset)) : new IntPtr(BitConverter.ToUInt32(bytes, offset));
  }
  public static string Cwd(int pid) {
    IntPtr h = OpenProcess(0x410, false, pid); // QUERY_INFORMATION | VM_READ
    if (h == IntPtr.Zero) return null;
    try {
      int width = IntPtr.Size, used;
      var info = new IntPtr[6];
      if (NtQueryInformationProcess(h, 0, info, width * 6, out used) != 0) return null;
      var peb = info[1];
      if (width == 8) {
        if (NtQueryInformationProcess(h, 26, info, width, out used) != 0) return null;
        if (info[0] != IntPtr.Zero) { width = 4; peb = info[0]; }
      }
      // PEB.ProcessParameters and RTL_USER_PROCESS_PARAMETERS.CurrentDirectory.DosPath
      // (UNICODE_STRING), using the target's pointer size, including WOW64.
      var parameters = Pointer(Read(h, peb + width * 4, width), 0, width);
      var dir = Read(h, parameters + (width == 8 ? 56 : 36), width * 2);
      int length = BitConverter.ToUInt16(dir, 0);
      if (length == 0 || length % 2 != 0 || length > BitConverter.ToUInt16(dir, 2)) return null;
      return Encoding.Unicode.GetString(Read(h, Pointer(dir, width, width), length));
    } catch (InvalidOperationException) { return null; }
    finally { CloseHandle(h); }
  }
}
'@
if (![ListenerDirectory]::Cwd($PID)) { throw 'Directory lookup unavailable' }
$session = (Get-Process -Id $PID).SessionId
# Compare native StartTime ticks on both sides of the snapshot. CIM CreationDate
# loses precision during conversion, so it cannot reliably identify the same process.
$birth = @{}
Get-Process | ForEach-Object {
  if ($_.SessionId -eq $session -and $_.StartTime) {
    $birth[[int]$_.Id] = $_.StartTime.ToUniversalTime().Ticks
  }
}
$processes = @{}
Get-CimInstance Win32_Process -Filter "SessionId=$session" -Property ProcessId,Name,CommandLine | ForEach-Object {
  if ($_.CommandLine) { $processes[[int]$_.ProcessId] = $_ }
}
$sockets = @(Get-NetTCPConnection -State Listen)
$rows = foreach ($socket in $sockets) {
  $id = [int]$socket.OwningProcess
  $owner = $processes[$id]
  if (!$owner -or !$birth[$id] -or $socket.LocalAddress -notin '127.0.0.1','0.0.0.0','::1','::') { continue }
  $cwd = [ListenerDirectory]::Cwd($id)
  if (!$cwd) { continue }
  $current = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (!$current -or !$current.StartTime) { continue }
  $started = $current.StartTime.ToUniversalTime().Ticks
  if ($started -ne $birth[$id]) { continue }
  [pscustomobject]@{pid=$id; name=[string]$owner.Name; command=[string]$owner.CommandLine; cwd=[string]$cwd;
    started=[string]$started; address=[string]$socket.LocalAddress; port=[int]$socket.LocalPort}
}
ConvertTo-Json -Compress -InputObject @($rows)
`;

const listener = z.object({
  pid: z.number().int().positive(),
  name: z.string().min(1),
  command: z.string().min(1),
  started: z.string().regex(/^\d+$/),
  port: z.number().int().min(1).max(65535),
  address: z.enum(['0.0.0.0', '127.0.0.1', '::', '::1']),
  cwd: z.string().regex(/^[a-z]:\\/i),
});

export function parseWindowsListeners(output: string): DetectedServer[] {
  const rows = z.array(z.unknown()).parse(JSON.parse(output));
  const seen = new Map<string, DetectedServer>();
  for (const row of rows) {
    const parsed = listener.safeParse(row);
    if (!parsed.success) continue;
    const { address, cwd, ...server } = parsed.data;
    const host = address.includes(':') ? '::1' : '127.0.0.1';
    const key = `${server.pid}:${server.port}`;
    if (host === '127.0.0.1' || !seen.has(key))
      seen.set(key, { ...server, host, cwd: path.win32.resolve(cwd) });
  }
  return [...seen.values()];
}

const powershell = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
const args = ['-NoProfile', '-NonInteractive', '-Command'];

export async function windowsListeners(signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)(powershell, [...args, snapshot], {
    windowsHide: true,
    timeout: 10_000,
    maxBuffer: 4 << 20,
    signal,
  }).catch(() => {
    throw new Error('Windows could not read local server directories. Use a Preview run configuration.');
  });
  // The process may inherit an 8.3 path (notably RUNNER~1 in TEMP), or start
  // through a junction. Compare real directories on both sides of the boundary.
  const listeners = parseWindowsListeners(stdout);
  const dirs = new Map<string, string>();
  await Promise.all(
    [...new Set(listeners.map((l) => l.cwd))].map(async (cwd) => {
      const dir = await realpath(cwd).catch(() => undefined);
      if (dir) dirs.set(cwd, dir);
    }),
  );
  return listeners.flatMap((l) => {
    const cwd = dirs.get(l.cwd);
    return cwd ? [{ ...l, cwd }] : [];
  });
}

// Keep one Process handle open across the identity check and Kill. A cached PID
// alone can refer to an unrelated process by the time the desktop asks to stop it.
export async function stopWindowsListener(pid: number, started: string, signal?: AbortSignal) {
  const script = `
$ErrorActionPreference = 'Stop'
$server = Get-Process -Id ([int]$env:LISTENER_PID) -ErrorAction SilentlyContinue
if (!$server) { exit 0 }
try {
  $null = $server.Handle
  if ($server.StartTime.ToUniversalTime().Ticks -ne [long]$env:LISTENER_STARTED) { exit 2 }
  $server.Kill()
  if (!$server.WaitForExit(2000)) { exit 3 }
} finally { $server.Dispose() }
`;
  await promisify(execFile)(powershell, [...args, script], {
    windowsHide: true,
    timeout: 5000,
    signal,
    env: { ...process.env, LISTENER_PID: String(pid), LISTENER_STARTED: started },
  });
}
