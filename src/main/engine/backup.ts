// Snapshots: <backupDir>\<Game name> [<appid>]\<date_time>\{snapshot.json, files\<root>\...}
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { snapshotAccounts } from '../steam/accounts.ts';
import { importShare } from './share.ts';
import type { GameRef, LocatedSaves, OnProgress, PortablePath, Problem, Reason, RegistryAccess, Snapshot, SnapshotData, Stored, StoredFile, StoredKey } from '../../shared/types.ts';
import { errorCode } from '../../shared/errors.ts';
import { newestDamaged } from '../../shared/labels.ts';

const win = path.win32;
const PARTIAL = '.partial';
/** Where deleted backups wait. Its name has no [app id], so it is never taken for a game. */
export const TRASH = 'Trash';
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

/** Runs fn over items, a few at a time; stops starting new work after the first error. */
export async function pool<T>(items: T[], fn: (item: T) => Promise<void>, size = 8): Promise<void> {
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !failed) {
      const item = items[next++];
      try { await fn(item); } catch (e) { failed = true; throw e; }
    }
  }));
}

export async function writeJson(file: string, data: unknown): Promise<void> {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2));
  await fs.rename(`${file}.tmp`, file);
}

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};

export const safeFolderName = (name: string) => {
  const s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)?$/i.test(s) ? `Game ${s}`.trim() : s;
};

const listDirs = async (dir: string): Promise<string[]> => {
  try { return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch (e) { if (errorCode(e) === 'ENOENT') return []; throw e; }
};

/** The game's backup folder is found by app ID, so a renamed game keeps its history. */
export async function gameFolder(backupDir: string, game: GameRef): Promise<string> {
  const found = (await listDirs(backupDir)).find((n) => n.endsWith(`[${game.appid}]`));
  return win.join(backupDir, found ?? `${safeFolderName(game.name)} [${game.appid}]`);
}

async function readSnapshot(dir: string): Promise<Snapshot | null> {
  try {
    const s = JSON.parse(await fs.readFile(win.join(dir, 'snapshot.json'), 'utf8')) as SnapshotData;
    if (s.version !== 1 || !Array.isArray(s.files) || !Array.isArray(s.registry)) return null;
    return { ...s, id: win.basename(dir), dir };
  } catch { return null; }
}

/** Newest first. Unfinished or unreadable folders are not listed. */
export async function listSnapshots(backupDir: string, game: GameRef): Promise<Snapshot[]> {
  const dir = await gameFolder(backupDir, game);
  const names = (await listDirs(dir)).filter((n) => !n.endsWith(PARTIAL));
  const all = (await Promise.all(names.map((n) => readSnapshot(win.join(dir, n))))).filter((s) => s !== null).filter((s) => s.appid === game.appid);
  return all.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}

/** A folder of its own, not a link to one somewhere else. */
export const isRealDir = (dir: string): Promise<boolean> => fs.lstat(dir).then((s) => s.isDirectory(), () => false);

/** The backups in the Trash. listDirs skips links, so nothing outside the Trash is ever reached. */
export async function listTrash(backupDir: string): Promise<Snapshot[]> {
  const trash = win.join(backupDir, TRASH);
  if (!await isRealDir(trash)) return [];
  const out: Snapshot[] = [];
  for (const name of await gameFolders(trash)) {
    const appid = Number(/\[(\d+)\]$/.exec(name)?.[1]);
    for (const id of await listDirs(win.join(trash, name))) {
      if (id.endsWith(PARTIAL)) continue;
      const s = await readSnapshot(win.join(trash, name, id));
      if (s?.appid === appid) out.push(s);
    }
  }
  return out;
}

/** Every game that has at least one backup. */
export async function listBackedUpGames(backupDir: string): Promise<GameRef[]> {
  const out: GameRef[] = [];
  for (const name of await listDirs(backupDir)) {
    const m = /^(.*) \[(\d+)\]$/.exec(name);
    if (!m) continue;
    const [latest] = await listSnapshots(backupDir, { appid: Number(m[2]), name: m[1] });
    if (latest) out.push({ appid: latest.appid, name: latest.name });
  }
  return out;
}

const fileKey = (f: PortablePath) => `${f.root}/${f.rel}`.toLowerCase();

/** True when sizes and modified times match the snapshot exactly. Registry saves are compared by sameRegistry. */
export function looksUnchanged(files: LocatedSaves['files'], snapshot: Snapshot | undefined): snapshot is Snapshot {
  if (!snapshot || files.length !== snapshot.files.length) return false;
  const old = new Map(snapshot.files.map((f) => [fileKey(f), f]));
  return files.every((f) => { const o = old.get(fileKey(f)); return o !== undefined && o.size === f.size && o.mtimeMs === f.mtimeMs; });
}

/** What the registry saves contain now, by key. */
export async function hashRegistry(keys: string[], registry: RegistryAccess): Promise<Map<string, string>> {
  const dir = await fs.mkdtemp(win.join(os.tmpdir(), 'game-saver-'));
  try {
    const hashes = new Map<string, string>();
    for (const [i, key] of keys.entries()) {
      const file = win.join(dir, `${i}.reg`);
      await registry.export(key, file);
      hashes.set(key.toLowerCase(), await hashFile(file));
    }
    return hashes;
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
export const sameRegistry = (now: Map<string, string>, snapshot: SnapshotData) => now.size === snapshot.registry.length && snapshot.registry.every((r) => now.get(r.key.toLowerCase()) === r.sha256);

/** True when a backup holds exactly these saves. Reads the files, as sizes and dates do not prove it. */
export async function holdsSaves(snapshot: SnapshotData, { files, registry: keys }: LocatedSaves, registry: RegistryAccess): Promise<boolean> {
  if (files.length !== snapshot.files.length || keys.length !== snapshot.registry.length || !(files.length + keys.length)) return false;
  const stored = new Map(snapshot.files.map((f) => [fileKey(f), f]));
  if (!files.every((f) => stored.get(fileKey(f))?.size === f.size)) return false;
  let same = true;
  await pool(files, async (f) => { if (same && await hashFile(f.abs) !== stored.get(fileKey(f))?.sha256) same = false; });
  return same && (!keys.length || sameRegistry(await hashRegistry(keys, registry), snapshot));
}

const sameContent = (a: SnapshotData, b: SnapshotData) => {
  if (a.files.length !== b.files.length || a.registry.length !== b.registry.length) return false;
  const hashes = new Map(b.files.map((f) => [fileKey(f), f.sha256]));
  const keys = new Map(b.registry.map((r) => [r.key.toLowerCase(), r.sha256]));
  return a.files.every((f) => hashes.get(fileKey(f)) === f.sha256) && a.registry.every((r) => keys.get(r.key.toLowerCase()) === r.sha256);
};

/** Copies one file and proves the copy matches, retrying if the game is still writing to it. */
async function copyVerified(src: string, dest: string): Promise<Omit<StoredFile, keyof PortablePath>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const before = await fs.stat(src);
      await fs.copyFile(src, dest);
      const [a, b] = [await hashFile(src), await hashFile(dest)];
      const after = await fs.stat(src);
      if (a === b && before.size === after.size && before.mtimeMs === after.mtimeMs) {
        await fs.chmod(dest, 0o666);
        await fs.utimes(dest, after.atime, after.mtime);
        return { size: after.size, mtimeMs: Math.trunc(after.mtimeMs), sha256: a };
      }
      if (attempt >= 4) throw new Error(`${win.basename(src)} kept changing while it was being copied. Close the game and try again.`);
    } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(errorCode(e))) throw e;
      if (attempt >= 4) throw new Error(`${win.basename(src)} is locked by another program. Close the game and try again.`, { cause: e });
    }
    await sleep(400 * attempt);
  }
}

interface SnapshotJob {
  backupDir: string;
  game: GameRef;
  located: LocatedSaves;
  reason?: Reason;
  keep?: number;
  registry: RegistryAccess;
  accounts?: number[];
  parallel?: number;
  onProgress?: OnProgress;
  now?: Date;
}
export type SnapshotResult = { status: 'created' | 'unchanged'; snapshot: Snapshot } | { status: 'empty'; snapshot?: undefined };

/**
 * The snapshot is built in a ".partial" folder and only renamed once every file is verified.
 */
export async function createSnapshot({ backupDir, game, located, reason = 'manual', keep = 10, registry, accounts = [], parallel = 8, onProgress, now = new Date() }: SnapshotJob): Promise<SnapshotResult> {
  const { files, registry: keys } = located;
  if (!keys.length && !files.some((f) => f.size > 0)) return { status: 'empty' };

  const root = win.parse(backupDir).root;
  await fs.access(root).catch(() => { throw new Error(`Drive ${root} is not available. Connect it or choose another backup location.`); });
  const snaps = await listSnapshots(backupDir, game);
  // Any good backup that holds these saves is enough, except when the newest is damaged, or for a restore, which has already looked closer.
  const good = reason === 'pre-restore' || newestDamaged(snaps) ? [] : snaps.filter((s) => !s.damaged);
  const alike = keys.length ? undefined : good.find((s) => looksUnchanged(files, s));
  if (alike) return { status: 'unchanged', snapshot: alike };

  const gameDir = await gameFolder(backupDir, game);
  await fs.mkdir(gameDir, { recursive: true });
  const bytes = files.reduce((n, f) => n + f.size, 0);
  const space = await fs.statfs(gameDir);
  if (space.bavail * space.bsize < bytes + 50 * 1048576) throw new Error(`Not enough free space on ${root} for this backup.`);

  for (const n of await listDirs(gameDir)) { // left over from a crash
    if (n.endsWith(PARTIAL)) await fs.rm(win.join(gameDir, n), { recursive: true, force: true });
  }

  const taken = new Set(await listDirs(gameDir));
  const base = stamp(now);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  const finalDir = win.join(gameDir, id);
  const work = finalDir + PARTIAL;

  try {
    await fs.mkdir(work);
    const dirs = new Set(files.map((f) => win.dirname(win.join(work, 'files', f.root, f.rel))));
    for (const d of dirs) await fs.mkdir(d, { recursive: true });
    let done = 0;
    const saved: StoredFile[] = [];
    await pool(files, async (f) => {
      saved.push({ root: f.root, rel: f.rel, ...(await copyVerified(f.abs, win.join(work, 'files', f.root, f.rel))) });
      onProgress?.({ done: ++done, total: files.length });
    }, parallel);
    saved.sort((a, b) => (fileKey(a) < fileKey(b) ? -1 : 1));

    const regs: StoredKey[] = [];
    if (keys.length) await fs.mkdir(win.join(work, 'registry'));
    for (const key of keys) {
      const file = `${regs.length}.reg`;
      await registry.export(key, win.join(work, 'registry', file));
      regs.push({ key, file, sha256: await hashFile(win.join(work, 'registry', file)) });
    }

    const snapshot: SnapshotData = {
      version: 1, appid: game.appid, name: game.name, createdAt: now.getTime(), reason, pinned: false,
      totalBytes: saved.reduce((n, f) => n + f.size, 0), files: saved, registry: regs,
    };
    snapshot.accounts = snapshotAccounts(snapshot, accounts);
    const same = good.find((s) => sameContent(snapshot, s));
    if (same) {
      // Only timestamps moved. Record them so the game is not reported as changed.
      await fs.rm(work, { recursive: true, force: true });
      const { id: _, dir, ...data } = { ...same, files: saved };
      await writeJson(win.join(dir, 'snapshot.json'), data);
      return { status: 'unchanged', snapshot: { ...same, files: saved } };
    }
    await writeJson(win.join(work, 'snapshot.json'), snapshot);
    await fs.rename(work, finalDir);
    await prune(backupDir, game, keep);
    return { status: 'created', snapshot: { ...snapshot, id, dir: finalDir } };
  } catch (e) {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    if (errorCode(e) === 'ENOSPC') throw new Error(`The backup drive ${root} is full.`, { cause: e });
    throw e;
  }
}

interface ImportJob { backupDir: string; file: string; nameFor: (game: GameRef) => string; now?: Date }

/** Adds a shared save to the backups. Nothing is restored, and nothing is kept unless the whole file checks out. */
export async function importSnapshot({ backupDir, file, nameFor, now = new Date() }: ImportJob): Promise<GameRef & { id: string }> {
  const root = win.parse(backupDir).root;
  await fs.access(root).catch(() => { throw new Error(`Drive ${root} is not available. Connect it or choose another backup location.`); });
  let work = '', finalDir = '';
  try {
    const data = await importShare(file, async (header, bytes) => {
      const gameDir = await gameFolder(backupDir, { appid: header.appid, name: nameFor(header) });
      await fs.mkdir(gameDir, { recursive: true });
      const space = await fs.statfs(gameDir);
      if (space.bavail * space.bsize < bytes + 50 * 1048576) throw new Error(`Not enough free space on ${root} for this save.`);
      const taken = new Set(await listDirs(gameDir));
      let id = `${stamp(now)}_shared`;
      for (let n = 2; taken.has(id) || taken.has(id + PARTIAL); n++) id = `${stamp(now)}_shared_${n}`;
      finalDir = win.join(gameDir, id);
      work = finalDir + PARTIAL;
      await fs.mkdir(work);
      return work;
    });
    const snapshot: SnapshotData = { version: 1, ...data, name: nameFor(data), createdAt: now.getTime(), reason: 'imported', pinned: false };
    await writeJson(win.join(work, 'snapshot.json'), snapshot);
    await fs.rename(work, finalDir);
    return { appid: snapshot.appid, name: snapshot.name, id: win.basename(finalDir) };
  } catch (e) {
    if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** Removes the oldest ordinary snapshots. Pinned, imported, pre-restore and damaged ones never count and are never removed. */
export async function prune(backupDir: string, game: GameRef, keep: number): Promise<void> {
  const ordinary = (await listSnapshots(backupDir, game)).filter((s) => !s.pinned && !s.damaged && s.reason !== 'pre-restore' && s.reason !== 'imported');
  for (const s of ordinary.slice(Math.max(1, keep))) await fs.rm(s.dir, { recursive: true, force: true });
}

const gameFolders = async (dir: string) => (await listDirs(dir)).filter((n) => / \[\d+\]$/.test(n));

/** How much is stored, for the "move backups?" question. */
export async function measureBackups(backupDir: string): Promise<Stored> {
  const out = { games: 0, snapshots: 0, bytes: 0 };
  for (const g of await listBackedUpGames(backupDir)) {
    const snaps = await listSnapshots(backupDir, g);
    out.games++; out.snapshots += snaps.length; out.bytes += snaps.reduce((n, s) => n + s.totalBytes, 0);
  }
  return out;
}

const notCopied = (s: Snapshot) => new Error(`The backup of ${s.name} from ${new Date(s.createdAt).toLocaleString()} did not copy correctly, so your backups are still in the old location. ${s.deletedAt ? 'It is in the Trash, so you can empty the Trash and try again.' : 'Use Check backups in Settings, then try again.'}`);

/**
 * Copies every backup to another location and checks each file. Nothing is removed here:
 * call the returned cleanup() once the new location is in use. Safe to repeat after a failure.
 */
export async function copyBackups(from: string, to: string, onProgress?: OnProgress): Promise<{ moved: number; cleanup: () => Promise<void> }> {
  const jobs: { s: Snapshot; gameDir: string }[] = [];
  for (const name of await gameFolders(from)) {
    const appid = Number(/\[(\d+)\]$/.exec(name)?.[1]);
    for (const s of await listSnapshots(from, { appid, name })) jobs.push({ s, gameDir: await gameFolder(to, { appid, name: s.name }) });
  }
  const live = jobs.length;
  for (const s of await listTrash(from)) jobs.push({ s, gameDir: await gameFolder(win.join(to, TRASH), s) }); // the Trash moves too
  await fs.mkdir(to, { recursive: true });
  const need = jobs.reduce((n, j) => n + j.s.totalBytes, 0);
  const space = await fs.statfs(to);
  if (space.bavail * space.bsize < need + 50 * 1048576) throw new Error('Not enough free space in the new location.');

  const total = jobs.reduce((n, j) => n + j.s.files.length + j.s.registry.length, 0);
  let done = 0;
  const old: string[] = [];
  for (const { s, gameDir } of jobs) {
    const items = [
      ...s.files.map((f) => ({ sha256: f.sha256, rel: ['files', f.root, ...f.rel.split('/')] })),
      ...s.registry.map((r) => ({ sha256: r.sha256, rel: ['registry', r.file] })),
    ];
    const json = await fs.readFile(win.join(s.dir, 'snapshot.json'));
    let id = s.id, present = false;
    for (let n = 2; ; n++) { // the new location may already hold backups of this game
      const there = await fs.readFile(win.join(gameDir, id, 'snapshot.json')).catch(() => null);
      if (there?.equals(json)) { present = true; break; }
      if (!there && !(await fs.access(win.join(gameDir, id)).then(() => true, () => false))) break;
      id = `${s.id}_${n}`;
    }
    const finalDir = win.join(gameDir, id);
    const dir = present ? finalDir : finalDir + PARTIAL;
    if (!present) await fs.rm(dir, { recursive: true, force: true });
    try {
      await pool(items, async (i) => {
        const src = win.join(s.dir, ...i.rel), dest = win.join(dir, ...i.rel);
        // One already marked as damaged must not hold back the rest: it moves exactly as it is, missing files and all.
        const expected = s.damaged ? await hashFile(src).catch((e) => { if (errorCode(e) === 'ENOENT') return null; throw e; }) : i.sha256;
        if (expected !== null) {
          if (!present) {
            await fs.mkdir(win.dirname(dest), { recursive: true });
            await fs.copyFile(src, dest).catch((e) => { throw errorCode(e) === 'ENOENT' ? notCopied(s) : e; });
            const st = await fs.stat(src);
            await fs.utimes(dest, st.atime, st.mtime);
          }
          if (await hashFile(dest) !== expected) throw notCopied(s);
        }
        onProgress?.({ done: ++done, total });
      });
      if (!present) {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(win.join(dir, 'snapshot.json'), json);
        await fs.rename(dir, finalDir);
      }
    } catch (e) { if (!present) await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); throw e; }
    old.push(s.dir);
  }
  return {
    moved: live,
    async cleanup() {
      for (const dir of old) await fs.rm(dir, { recursive: true, force: true });
      // Only folders that are now empty go; anything else the user keeps there stays.
      for (const name of await gameFolders(from)) await fs.rmdir(win.join(from, name)).catch(() => {});
      const trash = win.join(from, TRASH);
      if (await isRealDir(trash)) {
        for (const name of await gameFolders(trash)) await fs.rmdir(win.join(trash, name)).catch(() => {});
        await fs.rmdir(trash).catch(() => {});
      }
      await fs.rmdir(from).catch(() => {});
    },
  };
}

export async function getSnapshot(backupDir: string, game: GameRef, id: string): Promise<Snapshot> {
  const s = (await listSnapshots(backupDir, game)).find((x) => x.id === id);
  if (!s) throw new Error('That backup no longer exists.');
  return s;
}

export async function setPinned(backupDir: string, game: GameRef, id: string, pinned: boolean): Promise<void> {
  const { id: _, dir, ...data } = await getSnapshot(backupDir, game, id);
  await writeJson(win.join(dir, 'snapshot.json'), { ...data, pinned: Boolean(pinned) });
}

export async function setDamaged(backupDir: string, game: GameRef, id: string, problem: Problem | null): Promise<void> {
  const { id: _, dir, ...data } = await getSnapshot(backupDir, game, id);
  await writeJson(win.join(dir, 'snapshot.json'), { ...data, damaged: problem ? true : undefined, problem: problem ?? undefined }); // undefined is left out
}
