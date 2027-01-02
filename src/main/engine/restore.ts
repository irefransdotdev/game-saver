import fs from 'node:fs/promises';
import path from 'node:path';
import { hashFile, pool } from './backup.ts';
import { retarget } from '../steam/accounts.ts';
import { fromPortable, isSafeRegistryKey, rootsFor, toPortable } from './locate.ts';
import type { LocationChecker } from './locate.ts';
import type { Env, Game, Move, OnProgress, PortablePath, RegistryAccess, Snapshot, StoredFile } from '../../shared/types.ts';
import { errorCode, errorMessage } from '../../shared/errors.ts';

const win = path.win32;

/** A file to restore: where its copy is stored and where it goes. */
export interface PlannedFile extends StoredFile { target: string; stored: string }

/** allowed: for saves from other people, the only places they may be written to. */
interface PlanOptions { move?: Move; allowed?: LocationChecker }

export const DAMAGED = 'This backup is damaged, so nothing was restored. Try an older one.';

/** Works out and checks every destination before anything is written. */
export async function planRestore(snapshot: Snapshot, game: Game, env: Env, { move, allowed }: PlanOptions = {}): Promise<PlannedFile[]> {
  const roots = rootsFor(env, game);
  const files: PlannedFile[] = [];
  for (const f of snapshot.files) {
    const target = fromPortable(move ? { root: f.root, rel: retarget(f.rel, move.from, move.to) } : f, roots);
    if (!target) {
      throw new Error(f.root === 'gameInstall'
        ? 'This game keeps its saves in its install folder. Reinstall the game first, then restore.'
        : f.root === 'ubisoft' ? 'Install Ubisoft Connect first, then restore.' : `The location "${f.root}" does not exist on this PC.`);
    }
    if (allowed && !allowed.file(target)) throw new Error('This shared save wants to put files outside the places this game is known to use, so it was not restored.');
    files.push({ ...f, target, stored: win.join(snapshot.dir, 'files', f.root, ...f.rel.split('/')) });
  }
  for (const r of snapshot.registry) {
    if (!isSafeRegistryKey(r.key) || (allowed && !allowed.registryKey(r.key)) || !/^\d+\.reg$/.test(r.file)) throw new Error('This backup contains an unsafe registry entry.');
  }
  return files;
}

/**
 * Reads a backup's stored copies. False when one is missing or no longer holds what was saved.
 * Throws when a copy cannot be read and nothing else is wrong, as that says nothing about the backup.
 */
export async function isIntact(snapshot: Snapshot): Promise<boolean> {
  let intact = true, unread: unknown;
  const attempt = async (test: () => Promise<boolean>) => {
    if (!intact) return;
    try { if (!await test()) intact = false; }
    catch (e) { if (errorCode(e) === 'ENOENT') intact = false; else unread ??= e; }
  };
  await pool(snapshot.files, (f) => attempt(async () => await hashFile(win.join(snapshot.dir, 'files', f.root, ...f.rel.split('/'))) === f.sha256));
  for (const r of snapshot.registry) {
    await attempt(async () => {
      const file = win.join(snapshot.dir, 'registry', r.file);
      if (await hashFile(file) !== r.sha256) return false;
      // A .reg file can write anywhere, so every section must belong to the recorded key.
      const allowed = r.key.replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\').toLowerCase();
      return [...(await fs.readFile(file, 'utf16le')).matchAll(/^\[(.+)\]\r?$/gm)].every(([, section]) => {
        const s = section.toLowerCase();
        return s === allowed || s.startsWith(`${allowed}\\`);
      });
    });
  }
  if (intact && unread !== undefined) throw unread;
  return intact;
}

/** A quick look that opens no file: false when a stored copy is gone or has another size. What cannot be seen is not called damage. */
export async function looksWhole(snapshot: Snapshot): Promise<boolean> {
  const stored = [
    ...snapshot.files.map((f) => ({ file: win.join(snapshot.dir, 'files', f.root, ...f.rel.split('/')), size: f.size })),
    ...snapshot.registry.map((r) => ({ file: win.join(snapshot.dir, 'registry', r.file), size: null })),
  ];
  let whole = true;
  await pool(stored, async ({ file, size }) => {
    if (!whole) return;
    try { const s = await fs.stat(file); if (s.isFile() && size !== null && s.size !== size) whole = false; }
    catch (e) { if (errorCode(e) === 'ENOENT') whole = false; }
  });
  return whole;
}

interface RestoreJob extends PlanOptions {
  snapshot: Snapshot;
  game: Game;
  env: Env;
  registry: RegistryAccess;
  backupCurrent: (targets: (PortablePath & { abs: string })[]) => Promise<void>;
  onProgress?: OnProgress;
}

/**
 * backupCurrent(targets) must save what is on disk now; it runs after all checks and before any write.
 * Files that exist now but are not in the snapshot are left alone.
 */
export async function restoreSnapshot({ snapshot, game, env, registry, backupCurrent, onProgress, move, allowed }: RestoreJob): Promise<{ restored: number }> {
  const files = await planRestore(snapshot, game, env, { move, allowed });
  if (!await isIntact(snapshot).catch(() => false)) throw new Error(DAMAGED);
  await backupCurrent(files.map((f) => ({ ...toPortable(f.target, rootsFor(env, game)), abs: f.target })));

  for (const d of new Set(files.map((f) => win.dirname(f.target)))) await fs.mkdir(d, { recursive: true });
  let done = 0;
  try {
    await pool(files, async (f) => {
      const tmp = `${f.target}.gamesaver-tmp`;
      try {
        await fs.copyFile(f.stored, tmp);
        if (await hashFile(tmp) !== f.sha256) throw new Error(`${win.basename(f.target)} could not be written correctly.`);
        await fs.utimes(tmp, new Date(), new Date(f.mtimeMs));
        await fs.chmod(f.target, 0o666).catch(() => {});
        await fs.rename(tmp, f.target);
      } catch (e) { await fs.rm(tmp, { force: true }).catch(() => {}); throw e; }
      onProgress?.({ done: ++done, total: files.length });
    });
    for (const r of snapshot.registry) await registry.import(win.join(snapshot.dir, 'registry', r.file));
  } catch (e) {
    throw new Error(`Restore stopped after ${done} of ${files.length} files: ${errorMessage(e)} Your earlier saves are in the newest backup.`, { cause: e });
  }
  return { restored: files.length + snapshot.registry.length };
}
