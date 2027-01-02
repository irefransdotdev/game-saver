// The app's own Trash: <backupDir>\Trash\<game folder>\<id>. Moving in and out is one rename on the same drive.
import fs from 'node:fs/promises';
import path from 'node:path';
import { gameFolder, isRealDir, listSnapshots, listTrash, TRASH, writeJson } from './backup.ts';
import { expired } from '../../shared/cleanup.ts';
import { errorCode } from '../../shared/errors.ts';
import type { Snapshot, SnapshotData, TrashItem } from '../../shared/types.ts';

const win = path.win32;
const exists = (p: string) => fs.lstat(p).then(() => true, () => false);
export const validDate = (d: unknown): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0;

/** Rewrites snapshot.json with some fields changed. A field set to undefined is removed. */
async function rewrite(dir: string, snapshot: Snapshot, patch: Partial<SnapshotData>): Promise<void> {
  await writeJson(win.join(dir, 'snapshot.json'), { ...snapshot, id: undefined, dir: undefined, ...patch });
}

/** An id not yet used in this folder. */
async function freeId(dir: string, id: string): Promise<string> {
  let next = id;
  for (let n = 2; await exists(win.join(dir, next)) || await exists(win.join(dir, `${next}.partial`)); n++) next = `${id}_${n}`;
  return next;
}

/** The folder, or something in it, is open in another program. */
export class FolderInUse extends Error {
  constructor(cause: unknown) { super('The folder of this backup is open in another program. Close it and try again.', { cause }); }
}

/** Waits a moment for a virus scanner or the like to let go. If it cannot be moved, its snapshot.json is as it was. */
async function move(snapshot: Snapshot, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { await fs.rename(snapshot.dir, to); return; } catch (e) {
      const inUse = ['EBUSY', 'EPERM', 'EACCES'].includes(errorCode(e));
      if (inUse && attempt < 4) { await new Promise((r) => { setTimeout(r, 150 * attempt); }); continue; }
      await rewrite(snapshot.dir, snapshot, {}).catch(() => {});
      await fs.rmdir(win.dirname(to)).catch(() => {}); // only works when empty
      throw inUse ? new FolderInUse(e) : e;
    }
  }
}

/** If this stops halfway, the backup is still an ordinary, working one: the date alone means nothing outside the Trash. */
export async function moveToTrash(backupDir: string, snapshot: Snapshot, now = Date.now()): Promise<void> {
  const trash = win.join(backupDir, TRASH);
  const gameDir = await gameFolder(trash, snapshot);
  await fs.mkdir(gameDir, { recursive: true });
  if (!await isRealDir(trash) || !await isRealDir(gameDir)) throw new Error('The Trash folder is a link to somewhere else, so it is not used.');
  const id = await freeId(gameDir, snapshot.id);
  await rewrite(snapshot.dir, snapshot, { deletedAt: now });
  try { await move(snapshot, win.join(gameDir, id)); } catch (e) { await fs.rmdir(trash).catch(() => {}); throw e; }
}

/**
 * Puts a backup back with its game. True when it had to be pinned: with too many newer ordinary backups,
 * the next backup would otherwise remove it for good.
 */
export async function recoverFromTrash(backupDir: string, snapshot: Snapshot, keep: number): Promise<boolean> {
  const gameDir = await gameFolder(backupDir, snapshot);
  await fs.mkdir(gameDir, { recursive: true });
  const id = await freeId(gameDir, snapshot.id);
  const ordinary = (s: Snapshot) => !s.pinned && !s.damaged && s.reason !== 'pre-restore' && s.reason !== 'imported';
  const newer = (await listSnapshots(backupDir, snapshot)).filter((s) => ordinary(s) && (s.createdAt > snapshot.createdAt || (s.createdAt === snapshot.createdAt && s.id > id)));
  const pin = ordinary(snapshot) && newer.length >= Math.max(1, keep) - 1;
  // Pinned before the move, so it is never in the game's folder without its protection.
  if (pin) await rewrite(snapshot.dir, snapshot, { pinned: true });
  const dir = win.join(gameDir, id);
  await move(snapshot, dir);
  // It is back already: a date that could not be removed means nothing outside the Trash.
  await rewrite(dir, snapshot, { deletedAt: undefined, ...(pin ? { pinned: true } : {}) }).catch(() => {});
  await removeEmpty(backupDir, win.dirname(snapshot.dir));
  return pin;
}

async function removeEmpty(backupDir: string, gameDir: string): Promise<void> {
  await fs.rmdir(gameDir).catch(() => {}); // only works when empty
  await fs.rmdir(win.join(backupDir, TRASH)).catch(() => {});
}

/** For good. snapshot.json goes last, so what could not be removed stays listed and can be tried again. Links are removed, never followed. */
export async function removeTrashed(backupDir: string, snapshot: Snapshot): Promise<void> {
  for (const part of ['files', 'registry']) await fs.rm(win.join(snapshot.dir, part), { recursive: true, force: true });
  await fs.rm(snapshot.dir, { recursive: true, force: true });
  await removeEmpty(backupDir, win.dirname(snapshot.dir));
}

/** Removes what has been in the Trash too long. Returns how many. Anything without a readable date is left alone. */
export async function purgeTrash(backupDir: string, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const s of await listTrash(backupDir)) {
    if (!validDate(s.deletedAt)) continue;
    try {
      if (s.deletedAt > now) await rewrite(s.dir, s, { deletedAt: now }); // the countdown starts today
      else if (expired(s.deletedAt, now)) { await removeTrashed(backupDir, s); removed++; }
    } catch { /* in use: tried again tomorrow */ }
  }
  return removed;
}

/** What the window shows, newest deletion first. */
export async function trashItems(backupDir: string, now = Date.now()): Promise<TrashItem[]> {
  return (await listTrash(backupDir)).map((s) => ({
    appid: s.appid, name: s.name, id: s.id, createdAt: s.createdAt, deletedAt: validDate(s.deletedAt) ? Math.min(s.deletedAt, now) : null,
    reason: s.reason, pinned: s.pinned, bytes: s.totalBytes, damaged: s.damaged === true,
  })).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0) || b.createdAt - a.createdAt);
}
