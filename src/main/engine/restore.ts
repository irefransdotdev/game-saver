import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hashFile, pool } from './backup.ts';
import { retarget } from '../steam/accounts.ts';
import { fromPortable, isSafeRegistryKey, rootsFor, toPortable } from './locate.ts';
import type { LocationChecker } from './locate.ts';
import type { Env, Game, Move, OnProgress, PortablePath, Problem, RegistryAccess, Snapshot, StoredFile } from '../../shared/types.ts';
import { errorCode, errorMessage } from '../../shared/errors.ts';

const win = path.win32;
/** What a restored file is called until all of them are ready. */
const TMP = '.gamesaver-tmp';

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

/** Where a restore writes, named the way a backup of those places would name them. */
export const targetsOf = (files: PlannedFile[], game: Game, env: Env) => files.map((f) => ({ ...toPortable(f.target, rootsFor(env, game)), abs: f.target }));

/** A .reg file can write anywhere, so every section must belong to the recorded key. */
async function staysInKey(file: string, key: string): Promise<boolean> {
  const allowed = key.replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\').toLowerCase();
  return [...(await fs.readFile(file, 'utf16le')).matchAll(/^\[(.+)\]\r?$/gm)].every(([, section]) => {
    const s = section.toLowerCase();
    return s === allowed || s.startsWith(`${allowed}\\`);
  });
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
      return await hashFile(file) === r.sha256 && await staysInKey(file, r.key);
    });
  }
  if (intact && unread !== undefined) throw unread;
  return intact;
}

/**
 * Lists what is wrong with a backup's stored copies, or null. Without contents only names and sizes are looked at, which
 * is quick. Throws when a copy cannot be read and nothing else is wrong, as that says nothing about the backup.
 */
export async function findProblem(snapshot: Snapshot, contents: boolean): Promise<Problem | null> {
  const problem: Problem = { missing: 0, incomplete: 0, changed: 0, names: [] };
  let unread: unknown;
  const look = async (file: string, name: string, size: number | undefined, same: () => Promise<boolean>) => {
    let wrong: 'missing' | 'incomplete' | 'changed' | null = null;
    try {
      const s = await fs.stat(file);
      if (!s.isFile()) { if (contents) throw new Error(`${name} cannot be read.`); return; }
      if (size !== undefined && s.size !== size) wrong = s.size < size ? 'incomplete' : 'changed';
      else if (contents && !await same()) wrong = 'changed';
    } catch (e) { if (errorCode(e) === 'ENOENT') wrong = 'missing'; else unread ??= e; }
    if (!wrong) return;
    problem[wrong]++;
    problem.names.push(name);
  };
  await pool(snapshot.files, (f) => {
    const file = win.join(snapshot.dir, 'files', f.root, ...f.rel.split('/'));
    return look(file, win.basename(f.rel), f.size, async () => await hashFile(file) === f.sha256);
  });
  for (const r of snapshot.registry) {
    const file = win.join(snapshot.dir, 'registry', r.file);
    await look(file, 'registry entry', undefined, async () => await hashFile(file) === r.sha256 && await staysInKey(file, r.key));
  }
  if (problem.names.length) return { ...problem, names: problem.names.sort().slice(0, 3) };
  if (unread !== undefined) throw unread;
  return null;
}

interface RestoreJob extends PlanOptions {
  snapshot: Snapshot;
  game: Game;
  env: Env;
  registry: RegistryAccess;
  backupCurrent: (targets: (PortablePath & { abs: string })[]) => Promise<void>;
  onProgress?: OnProgress;
}

const LOCKED = ['EBUSY', 'EPERM', 'EACCES'];
/** True when Windows refused because another program, such as the game itself, has a file open. */
export const isLocked = (e: unknown): boolean => LOCKED.includes(errorCode(e)) || (e instanceof Error && e.cause !== undefined && isLocked(e.cause));

/** Other programs, such as a virus scanner, often hold a file for a moment only. */
async function patiently(work: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { await work(); return; } catch (e) {
      if (attempt >= 4 || !LOCKED.includes(errorCode(e))) throw e;
      await new Promise<void>((r) => { setTimeout(r, 100 * attempt); });
    }
  }
}

const exists = async (file: string) => (await fs.stat(file).catch(() => null)) !== null;

/** Windows refuses to rename a file that is in use, also to its own name. */
async function assertReplaceable(files: PlannedFile[]): Promise<void> {
  await pool(files, async ({ target }) => {
    if (!await exists(target)) return;
    try { await patiently(() => fs.rename(target, target)); } catch (e) {
      throw new Error(`Nothing was changed. ${win.basename(target)} is open in another program.`, { cause: e });
    }
  });
}

/** Puts every prepared file in place, then the registry saves. If one fails, all of them go back to how they were. */
async function replaceAll(files: PlannedFile[], snapshot: Snapshot, registry: RegistryAccess): Promise<void> {
  const undo: (() => Promise<unknown>)[] = [];
  const old = (f: PlannedFile) => `${f.target}.gamesaver-old`;
  const dir = await fs.mkdtemp(win.join(os.tmpdir(), 'game-saver-'));
  let whole = true; // all files are from the same save, the new one or the old one
  try {
    for (const f of files) {
      if (await exists(f.target)) {
        await fs.rm(old(f), { force: true });
        await fs.link(f.target, old(f)).catch(() => fs.copyFile(f.target, old(f))); // not every drive has links
        await fs.chmod(f.target, 0o666).catch(() => {});
        await patiently(() => fs.rename(`${f.target}${TMP}`, f.target));
        undo.push(() => patiently(() => fs.rename(old(f), f.target)));
      } else {
        await fs.rename(`${f.target}${TMP}`, f.target);
        undo.push(() => fs.rm(f.target, { force: true }));
      }
    }
    for (const [i, r] of snapshot.registry.entries()) {
      const before = win.join(dir, `${i}.reg`);
      if (await registry.exists(r.key)) { await registry.export(r.key, before); undo.push(() => registry.import(before)); }
      await registry.import(win.join(snapshot.dir, 'registry', r.file));
    }
  } catch (e) {
    for (const back of undo.reverse()) await back().catch(() => { whole = false; });
    throw new Error(whole ? `Nothing was changed. ${errorMessage(e)}` : `Restore stopped part way: ${errorMessage(e)} Your earlier saves are in your backups.`, { cause: e });
  } finally {
    if (whole) for (const f of files) await fs.rm(old(f), { force: true }).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * backupCurrent(targets) must save what is on disk now; it runs after all checks and before any write.
 * Either every file is replaced or none is. Files that exist now but are not in the snapshot are left alone.
 */
export async function restoreSnapshot({ snapshot, game, env, registry, backupCurrent, onProgress, move, allowed }: RestoreJob): Promise<{ restored: number }> {
  const files = await planRestore(snapshot, game, env, { move, allowed });
  if (!await isIntact(snapshot).catch(() => false)) throw new Error(DAMAGED);
  await assertReplaceable(files);
  await backupCurrent(targetsOf(files, game, env));

  for (const d of new Set(files.map((f) => win.dirname(f.target)))) await fs.mkdir(d, { recursive: true });
  let done = 0;
  try {
    await pool(files, async (f) => {
      const tmp = `${f.target}${TMP}`;
      await fs.copyFile(f.stored, tmp);
      if (await hashFile(tmp) !== f.sha256) throw new Error(`Nothing was changed. ${win.basename(f.target)} could not be written correctly.`);
      await fs.chmod(tmp, 0o666);
      await fs.utimes(tmp, new Date(), new Date(f.mtimeMs));
      onProgress?.({ done: ++done, total: files.length });
    });
    await replaceAll(files, snapshot, registry);
  } finally {
    for (const f of files) await fs.rm(`${f.target}${TMP}`, { force: true }).catch(() => {});
  }
  return { restored: files.length + snapshot.registry.length };
}
