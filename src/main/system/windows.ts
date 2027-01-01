// Windows-specific lookups. Everything else takes the resulting `env` object, so tests can fake it.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, statfs } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import path from 'node:path';
import type { Drive, Env, RegistryAccess } from '../../shared/types.ts';
import { errorCode } from '../../shared/errors.ts';

const run = promisify(execFile);
const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
export const REG = path.join(SYS, 'reg.exe');

const SCRIPT = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -Namespace GS -Name KF -MemberDefinition '[DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr p);'
function Get-Known($g) { $p=[IntPtr]::Zero; if ([GS.KF]::SHGetKnownFolderPath([Guid]$g,0x4000,[IntPtr]::Zero,[ref]$p) -eq 0) { [Runtime.InteropServices.Marshal]::PtrToStringUni($p) } }
function Get-Reg($k,$n) { (Get-ItemProperty -LiteralPath $k -ErrorAction SilentlyContinue).$n }
$steam = Get-Reg 'HKCU:\\Software\\Valve\\Steam' 'SteamPath'
if (-not $steam) { $steam = Get-Reg 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam' 'InstallPath' }
$ubi = Get-Reg 'HKLM:\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher' 'InstallDir'
[pscustomobject]@{
  steamPath=$steam; ubisoftPath=$ubi; home=$env:USERPROFILE; userName=$env:USERNAME
  documents=Get-Known 'FDD39AD0-238F-46AF-ADB4-6C85480369C7'
  savedGames=Get-Known '4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4'
  localAppData=Get-Known 'F1B32785-6FBA-4FCF-9D55-7B8E7F157091'
  localLow=Get-Known 'A520A1A4-1780-4FF6-BD18-167343C5AF16'
  roaming=Get-Known '3EB685DB-65F9-4CF6-A03A-E3EF65729F3D'
  programData=$env:ProgramData; publicDir=$env:PUBLIC; winDir=$env:windir
} | ConvertTo-Json -Compress`;

export async function readSystemEnv(): Promise<Env> {
  const exe = path.join(SYS, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 30000 });
  const env = JSON.parse(stdout.trim()) as Env;
  const tidy = (p: string) => path.win32.normalize(p).replace(/(?<!:)\\+$/, '');
  for (const key of ['documents', 'savedGames', 'localAppData', 'localLow', 'roaming', 'programData', 'publicDir', 'winDir', 'steamPath', 'ubisoftPath'] as const) {
    env[key] = env[key] ? tidy(env[key]) : null;
  }
  env.home = tidy(env.home);
  env.localLow ??= path.join(env.home, 'AppData', 'LocalLow');
  env.savedGames ??= path.join(env.home, 'Saved Games');
  return env;
}

async function regQuery(args: string[]): Promise<string> {
  try { return (await run(REG, ['query', ...args], { windowsHide: true, timeout: 10000, maxBuffer: 1 << 24 })).stdout; }
  catch (e) { if (errorCode(e) === '1') return ''; throw e; } // 1 = key or value not found
}

export function parseRunning(text: string): Set<number> {
  const ids = new Set<number>();
  let app: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const key = /^HKEY_.*\\Apps\\(\d+)$/i.exec(line.trim());
    if (key) app = Number(key[1]);
    else if (/^HKEY_/i.test(line)) app = null;
    else if (app && /^\s+Running\s+REG_DWORD\s+0x0*[1-9a-f]/i.test(line)) ids.add(app);
  }
  return ids;
}

// Checking every few seconds must cost next to nothing, so values are read straight from Windows.
// If that is unavailable, reg.exe does the same job at a far higher price.
const readDword = (() => {
  try {
    const koffi = createRequire(import.meta.url)('koffi');
    const query = koffi.load('advapi32.dll').func('int32_t __stdcall RegGetValueW(intptr_t key, str16 sub, str16 name, uint32_t flags, void *type, _Out_ uint32_t *data, _Inout_ uint32_t *size)');
    const HKCU = -2147483647, DWORD_ONLY = 0x10;
    return (key: string, name: string): number => { const data = [0]; return query(HKCU, key, name, DWORD_ONLY, null, data, [4]) === 0 ? data[0] : 0; };
  } catch { return null; }
})();
const STEAM = 'Software\\Valve\\Steam';
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return errorCode(e) !== 'ESRCH'; } };

/** App IDs Steam says are running, out of `watched` plus whichever game Steam names itself. */
export async function readRunningApps(watched: number[] = []): Promise<Set<number>> {
  if (!readDword) return readRunningAppsSlowly();
  const pid = readDword(`${STEAM}\\ActiveProcess`, 'pid');
  if (!pid || !isAlive(pid)) return new Set(); // flags left behind by a Steam crash are ignored
  const ids = new Set(watched.filter((id) => readDword(`${STEAM}\\Apps\\${id}`, 'Running')));
  const current = readDword(STEAM, 'RunningAppID');
  if (current) ids.add(current);
  return ids;
}

export async function readRunningAppsSlowly(): Promise<Set<number>> {
  const active = await regQuery(['HKCU\\Software\\Valve\\Steam\\ActiveProcess', '/v', 'pid']);
  const pid = parseInt(/\bpid\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(active)?.[1] ?? '0', 16);
  if (!pid || !isAlive(pid)) return new Set();
  return parseRunning(await regQuery(['HKCU\\Software\\Valve\\Steam\\Apps', '/s', '/v', 'Running']));
}

/** Drives that can hold backups. */
export async function listDrives(): Promise<Drive[]> {
  const found = await Promise.all([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(async (letter) => {
    try {
      await access(`${letter}:\\`, constants.W_OK);
      const s = await statfs(`${letter}:\\`);
      return { letter, freeBytes: s.bavail * s.bsize };
    } catch { return null; }
  }));
  return found.filter((d) => d !== null);
}

/** Short ID of the account signed in to Steam right now, or null. */
export async function readActiveAccount(): Promise<number | null> {
  const text = await regQuery(['HKCU\\Software\\Valve\\Steam\\ActiveProcess', '/v', 'ActiveUser']);
  return parseInt(/\bActiveUser\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(text)?.[1] ?? '0', 16) || null;
}

// --- registry saves ---
export const registry: RegistryAccess = {
  async exists(key) { return (await regQuery([key])) !== ''; },
  async export(key, file) { await run(REG, ['export', key, file, '/y'], { windowsHide: true, timeout: 20000 }); },
  async import(file) { await run(REG, ['import', file], { windowsHide: true, timeout: 20000 }); },
};
