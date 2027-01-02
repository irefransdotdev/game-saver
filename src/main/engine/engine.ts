// The app's brain: owns settings and the game list, and runs backups and restores one at a time.
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { filesOfAccount, listAccounts, mentionsAccount, snapshotAccounts } from '../steam/accounts.ts';
import { copyBackups, createSnapshot, gameFolder, getSnapshot, hashRegistry, holdsSaves, importSnapshot, listBackedUpGames, listSnapshots, listTrash, looksUnchanged, measureBackups, sameRegistry, setDamaged, setPinned, writeJson } from './backup.ts';
import { isInside, isTooBroad, locateSaves, saveLocationChecker } from './locate.ts';
import { savesFromPlaying } from './played.ts';
import { suggestSaves, without } from './suggest.ts';
import { DAMAGED, findProblem, isIntact, isLocked, planRestore, restoreSnapshot, targetsOf } from './restore.ts';
import { exportShare } from './share.ts';
import { FolderInUse, moveToTrash, purgeTrash, recoverFromTrash, removeTrashed, trashItems } from './trash.ts';
import { cleanName, readInstalledGames, readLastPlayed, readRememberedIds, readTimes, rememberedGames } from '../steam/library.ts';
import * as system from '../system/windows.ts';
import { GameWatcher, waitUntilSettled } from './watcher.ts';
import { loadManifestInWorker, readAppInfoInWorker } from '../data/worker.ts';
import type { AppInfoMap } from '../steam/appinfo.ts';
import type { LocationChecker, SaveSources } from './locate.ts';
import type { ManifestOptions } from '../data/manifest.ts';
import type { SettleOptions } from './watcher.ts';
import type { Account, Action, AutoBackupResult, Away, BackupAccounts, BackupAllResult, BackupResult, CheckResult, CheckState, CopyProgress, DamagedBackup, Drive, EmptyResult, Env, Game, GameRef, GameStatus, LibraryView, LocatedSaves, LocationPlan, LocationResult, Manifest, Move, OnProgress, PortablePath, Problem, Progress, Reason, RestorePreview, RestoreResult, ScanStep, Settings, Snapshot, Stored, SuggestedSave, SystemAccess, TrashItem, TrashRef } from '../../shared/types.ts';
import { errorCode, errorMessage } from '../../shared/errors.ts';
import { CORNERS, latestBackup, needsBackup, newestDamaged } from '../../shared/labels.ts';
import { driveLow, keptBecause, totalSize } from '../../shared/cleanup.ts';

const win = path.win32;
export const DEFAULTS: Settings = { backupDir: 'E:\\GameSaves', keep: 10, autoBackup: true, startWithWindows: false, cardCorner: CORNERS[0][0], findByPlay: true, findByName: true, customFolders: {} };

/** E:\GameSaves where possible; otherwise the roomiest drive that is not Windows' own, then the user's folder. */
export function defaultBackupDir(drives: Drive[], env: Pick<Env, 'home' | 'winDir'>): string {
  const usable = drives.filter((d) => d.freeBytes > 1024 ** 3);
  if (usable.some((d) => d.letter === 'E')) return DEFAULTS.backupDir;
  const windowsDrive = (env.winDir ?? 'C:')[0].toUpperCase();
  const [best] = usable.filter((d) => d.letter !== windowsDrive).sort((a, b) => b.freeBytes - a.freeBytes);
  return best ? `${best.letter}:\\GameSaves` : win.join(env.home, 'GameSaves');
}

interface EngineOptions { dataDir: string; sys?: SystemAccess; manifestOptions?: ManifestOptions; pollMs?: number; settle?: SettleOptions }
interface EngineEvents {
  changed: [];
  running: [];
  activity: [];
  progress: [Progress];
  /** A game closed and its backup begins. 'auto-backup' always follows. */
  'auto-backup-start': [GameRef];
  'auto-backup': [AutoBackupResult];
  'saves-missing': [{ appid: number; name: string }];
  'backups-damaged': [DamagedBackup[]];
  /** The backups can be reached again, and the list is up to date. */
  'backups-back': [];
}
/** What is known about one game since the last check. */
export interface GameState extends GameStatus { game: Game }
type StepFn = (name: ScanStep, done?: number, total?: number | null) => void;
interface Batch { index: number; count: number }

const isDir = (dir: string) => fs.stat(dir).then((s) => s.isDirectory(), () => false);
const exists = (file: string) => fs.access(file).then(() => true, (e) => errorCode(e) !== 'ENOENT');

const LONG_SESSION = 6 * 60 * 60_000; // Steam tells when a game was last played, not for how long

export class Engine extends EventEmitter<EngineEvents> {
  #queue: Promise<unknown> = Promise.resolve();
  #checking: Promise<CheckResult> | null = null;
  #checkStopped = false;
  /** Kept in memory only, for Settings. */
  checkState: CheckState = { running: null, last: null };
  readonly settingsFile: string;
  readonly manifestFile: string;
  readonly dataDir: string;
  readonly sys: SystemAccess;
  readonly manifestOptions: ManifestOptions;
  readonly settle: SettleOptions;
  readonly watcher: GameWatcher;
  games = new Map<number, GameState>();
  /** Games that closed with their saves gone, until saves are seen again. Kept apart because every check rebuilds the state. */
  #missing = new Set<number>();
  /** When each running game was first seen, by app ID. */
  readonly #since = new Map<number, number>();
  #steamPlayed = new Map<number, number>(); // as Steam knew it at the last scan
  readonly #seen = new Map<number, number>(); // when each game was last seen running, as Steam notes it a little later
  /** Why the last backup of a game failed. Kept apart for the same reason. */
  #failed = new Map<number, string>();
  trash: TrashItem[] = [];
  #purgeTimer?: NodeJS.Timeout;
  warnings: string[] = [];
  /** What is being worked on right now. */
  activity: { action: Action; name: string } | null = null;
  /** Name of the game whose saves are being looked for after it closed. Other work may go on meanwhile. */
  finding: string | null = null;
  settings: Settings = DEFAULTS;
  /** Set while the backups cannot be reached. Nothing is backed up then, so no second set of backups is started by accident. */
  away: Away | null = null;
  #awayTimer?: NodeJS.Timeout;
  #returning = false;
  #pollMs: number;
  accounts: Account[] = [];
  // Known once init() has run.
  env!: Env & { steamPath: string };
  appinfo: AppInfoMap = new Map();
  manifest: Manifest = { games: {}, total: 0, checkedAt: 0, error: null };

  constructor({ dataDir, sys = system, manifestOptions = {}, pollMs = 5000, settle = {} }: EngineOptions) {
    super();
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.manifestFile = path.join(dataDir, 'save-database.json');
    this.dataDir = dataDir;
    this.sys = sys;
    this.manifestOptions = manifestOptions;
    this.settle = settle;
    this.#pollMs = pollMs;
    this.watcher = new GameWatcher(() => sys.readRunningApps(this.#watched()), pollMs);
    this.watcher.on('started', (id) => { this.#since.set(id, Date.now() - pollMs); this.#seen.set(id, Date.now()); this.emit('running'); }); // it may have started right after the last look
    this.watcher.on('exited', (id) => { this.emit('running'); this.#onExit(id); });
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    let saved: Partial<Settings> = {};
    try { saved = JSON.parse(await fs.readFile(this.settingsFile, 'utf8')); }
    catch (e) { if (errorCode(e) !== 'ENOENT') await fs.copyFile(this.settingsFile, `${this.settingsFile}.broken`).catch(() => {}); }
    this.settings = { ...DEFAULTS, ...saved };
    const env = await this.sys.readSystemEnv();
    if (!env.steamPath) throw new Error('Steam was not found on this PC.');
    this.env = { ...env, steamPath: env.steamPath };
    if (!saved.backupDir) await this.#save({ backupDir: defaultBackupDir(await this.sys.listDrives?.() ?? [], this.env) });
    await this.scan();
    this.watcher.start();
    // Old backups leave the Trash after startup, then once a day.
    const purge = () => { this.purgeTrash().catch(() => {}); }; // an unavailable drive is skipped
    purge();
    clearInterval(this.#purgeTimer);
    this.#purgeTimer = setInterval(purge, 86400000);
    this.#purgeTimer.unref();
  }

  #watched() { return [...this.games.values()].flatMap(({ game }) => [game.appid, ...game.aliases]); }

  /** Names of games being played now. */
  playing() { return [...this.games.values()].filter((s) => this.isRunning(s.game)).map((s) => s.game.name); }

  /** Resolves when no backup, restore or move is in progress. */
  async idle(): Promise<void> { let last: unknown; while (last !== this.#queue) { last = this.#queue; await last; } }

  /** Like #locked, and lets the tray show what is happening. */
  #working<T>(action: Action, name: string, job: () => Promise<T>): Promise<T> {
    return this.#locked(async () => {
      this.activity = { action, name };
      this.emit('activity');
      try { return await job(); } finally { this.activity = null; this.emit('activity'); }
    });
  }

  #locked<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job);
    this.#queue = run.catch(() => {});
    return run;
  }

  // --- reaching the backups ---

  async #look(): Promise<Away | null> {
    const { backupDir, usedBackupDir } = this.settings;
    if (!await fs.access(win.parse(backupDir).root).then(() => true, () => false)) return 'drive';
    return usedBackupDir === backupDir && !await isDir(backupDir) ? 'folder' : null;
  }

  #setAway(away: Away | null): void {
    if (away === this.away) return;
    if (!away) this.#returning = true;
    this.away = away;
    clearInterval(this.#awayTimer);
    if (!away) return;
    this.#awayTimer = setInterval(() => { this.findBackups().catch(() => {}); }, this.#pollMs); // only while they are missing
    this.#awayTimer.unref();
    this.trash = [];
    for (const [id, s] of this.games) {
      if (!s.game.installPath && !s.files && !s.registry && !this.settings.customFolders[id]?.length) this.games.delete(id); // only known from its backups
      else this.games.set(id, { ...s, backups: [], active: null, missing: false, status: s.status === 'none' ? 'none' : 'away' });
    }
    this.emit('changed');
  }

  /** Looks where the backups should be. When they are back, the list is read again. True when they can be reached. */
  async findBackups(): Promise<boolean> {
    const away = await this.#look();
    if (away) this.#setAway(away);
    else if (this.away) await (this.#finding ??= this.scan().finally(() => { this.#finding = null; }));
    return !this.away;
  }
  #finding: Promise<void> | null = null;

  /** Must be called before anything is written, as writing would make a missing folder again. */
  async #assertReachable(): Promise<void> {
    const away = await this.#look();
    if (!away) return;
    this.#setAway(away);
    const { backupDir } = this.settings;
    throw new Error(away === 'drive' ? `Drive ${win.parse(backupDir).root} is not available. Connect it or choose another backup location.`
      : `Your backup folder ${backupDir} is missing. Put it back or choose where it is now.`);
  }

  async #noteUsed(): Promise<void> {
    const { backupDir, usedBackupDir } = this.settings;
    if (usedBackupDir !== backupDir) await this.#save({ usedBackupDir: backupDir });
  }

  // --- games ---

  scan({ refreshDatabase = false, fresh = false }: { refreshDatabase?: boolean; fresh?: boolean } = {}): Promise<void> {
    const step: StepFn = (name, done = 0, total = null) => this.emit('progress', { action: 'scan', step: name, done, total });
    return this.#locked(async () => {
      try { await this.#scan({ force: refreshDatabase || fresh, fresh }, step); } finally { step('end', 0, 0); }
    });
  }

  async #scan(database: ManifestOptions, step: StepFn): Promise<void> {
    step('library');
    this.#setAway(await this.#look());
    const info = await readAppInfoInWorker(this.env.steamPath);
    const installed = await readInstalledGames(this.env.steamPath, info.apps);
    this.#steamPlayed = await readLastPlayed(this.env.steamPath);
    const known = await readRememberedIds(this.env.steamPath);
    let backedUp: GameRef[] = [];
    try { backedUp = await listBackedUpGames(this.settings.backupDir); } catch { /* drive missing: shown in the status bar */ }
    const ids = new Set([...installed.flatMap((g) => [g.appid, ...g.aliases]), ...known, ...backedUp.map((b) => b.appid)]);
    const manifest = await loadManifestInWorker(this.manifestFile, { ...this.manifestOptions, ...database }, [...ids], step);
    this.appinfo = info.apps;
    this.manifest = manifest;
    this.accounts = await listAccounts(this.env.steamPath);
    this.warnings = [info.warning, manifest.error === null ? null : (manifest.total
      ? 'The save database could not be updated. Using the saved copy.'
      : 'The save database could not be downloaded, so many saves will not be found. Check your internet connection and refresh it in Settings.')].filter((w) => w !== null);

    const list: Game[] = [...installed, ...rememberedGames(known, info.apps, manifest.games, installed)];
    for (const b of backedUp) {
      if (!list.some((g) => g.appid === b.appid || g.aliases.includes(b.appid))) list.push({ ...b, installPath: null, library: null, aliases: [] });
    }
    const next = new Map<number, GameState>();
    for (const [i, game] of list.entries()) {
      step('games', i, list.length);
      const state = await this.#inspect(game);
      if (game.installPath || state.files || state.registry || state.backups.length || this.settings.customFolders[game.appid]?.length) next.set(game.appid, state);
    }
    this.games = next;
    for (const s of next.values()) s.suggested = without(s.suggested, this.#othersFolders(s.game)); // all of them are known only now
    await this.#readTrash();
    if (!this.away && (this.trash.length || [...next.values()].some((s) => s.backups.length))) await this.#noteUsed();
    this.emit('changed');
    if (this.#returning && !this.away) { this.#returning = false; this.emit('backups-back'); }
  }

  #sources(game: Game): SaveSources {
    return {
      ufs: this.appinfo.get(game.appid)?.ufs, manifest: this.manifest.games[game.appid],
      custom: this.settings.customFolders[game.appid], registry: this.sys.registry,
    };
  }

  #locate(game: Game) { return locateSaves(game, this.env, this.#sources(game)); }

  #othersFolders(game: Game) { return [...this.games.values()].filter((s) => s.game.appid !== game.appid).flatMap((s) => s.folders.map((f) => f.path)); }

  #notSavesOf(game: Game) { return [...(this.settings.notSaves?.[game.appid] ?? []), ...this.#othersFolders(game), this.settings.backupDir, this.dataDir]; }

  #suggest(game: Game) {
    const { findByPlay, findByName, playSaves } = this.settings;
    return suggestSaves(game, this.env, this.sys.registry, this.#notSavesOf(game), findByPlay ? playSaves?.[game.appid] : [], findByName);
  }

  async #lastPlayed(game: Game): Promise<number> {
    return Math.max((await readTimes(game)).playedAt, ...[game.appid, ...game.aliases].flatMap((id) => [this.#steamPlayed.get(id) ?? 0, this.#seen.get(id) ?? 0]));
  }

  async #inspect(game: Game): Promise<GameState> {
    const located = await this.#locate(game);
    let snaps: Snapshot[] = [];
    if (!this.away) try { snaps = await listSnapshots(this.settings.backupDir, game); } catch { /* drive missing */ }
    const has = located.files.some((f) => f.size > 0) || located.registry.length > 0;
    if (has) this.#missing.delete(game.appid);
    // Any snapshot counts: after restoring an older one, the saves match that one and not the newest. Unless the newest is damaged: then a fresh one is due.
    let alike = snaps.filter((s) => !s.damaged && looksUnchanged(located.files, s) && located.registry.length === s.registry.length);
    if (alike.length && located.registry.length) {
      try { const now = await hashRegistry(located.registry, this.sys.registry); alike = alike.filter((s) => sameRegistry(now, s)); } catch { alike = []; } // not sure it is safe, so offer a backup
    }
    const status = !has ? 'none' : this.away ? 'away' : alike.length && !newestDamaged(snaps) ? 'ok' : snaps.some((s) => s.reason !== 'imported') ? 'changed' : 'never';
    if (status === 'ok' || status === 'none') this.#failed.delete(game.appid);
    const suggested = has || this.#missing.has(game.appid) ? [] : await this.#suggest(game);
    return {
      game, suggested,
      playedAt: await this.#lastPlayed(game),
      files: located.files.length, registry: located.registry.length,
      bytes: located.files.reduce((n, f) => n + f.size, 0),
      folders: located.folders,
      status,
      steamCloud: Boolean(this.appinfo.get(game.appid)?.ufs?.quota),
      missing: this.#missing.has(game.appid),
      failed: this.#failed.get(game.appid),
      active: has ? (latestBackup(alike) ?? alike.at(0))?.id ?? null : null, // older versions could make several alike
      backups: snaps.map((s) => ({ id: s.id, createdAt: s.createdAt, reason: s.reason, pinned: s.pinned, bytes: s.totalBytes, files: s.files.length + s.registry.length, originalCreatedAt: s.originalCreatedAt, damaged: s.damaged === true, problem: s.damaged ? s.problem : undefined })),
    };
  }

  #state(appid: number): GameState {
    const state = this.games.get(appid);
    if (!state) throw new Error('That game is no longer in the list. Rescan and try again.');
    return state;
  }

  async #update(game: Game): Promise<void> {
    this.games.set(game.appid, await this.#inspect(game));
    this.emit('changed');
  }

  #refresh(): Promise<void> {
    return this.#locked(async () => {
      await this.#assertReachable();
      for (const { game } of [...this.games.values()]) this.games.set(game.appid, await this.#inspect(game));
      this.emit('changed');
    });
  }

  isRunning(game: Game): boolean { return [game.appid, ...game.aliases].some((id) => this.watcher.running.has(id)); }

  async view(): Promise<LibraryView> {
    const away = await this.#look(); // so the window never shows old facts about backups that are gone
    if (away) this.#setAway(away);
    else if (this.away) this.findBackups().catch(() => {}); // not awaited: it reads everything again
    let freeBytes: number | null = null;
    let totalBytes: number | null = null;
    try { const s = await fs.statfs(win.parse(this.settings.backupDir).root); freeBytes = s.bavail * s.bsize; totalBytes = s.blocks * s.bsize; } catch { /* drive missing */ }
    // There is room again, so the next time it runs low is news. Not awaited: a long backup may be in the queue.
    if (this.settings.hiddenDriveWarning && freeBytes !== null && !driveLow(freeBytes, totalBytes)) this.#locked(() => this.#save({ hiddenDriveWarning: false })).catch(() => {});
    return {
      games: [...this.games.values()].map(({ game, ...s }) => ({
        ...s, appid: game.appid, name: game.name, installed: Boolean(game.installPath), installPath: game.installPath, running: this.isRunning(game),
        customFolders: this.settings.customFolders[game.appid] ?? [], foundBy: this.#foundBy(game.appid),
      })).sort((a, b) => a.name.localeCompare(b.name)),
      away: this.away, settings: this.settings, freeBytes, totalBytes, trash: this.trash, warnings: this.warnings,
      database: { games: this.manifest.total, checkedAt: this.manifest.checkedAt },
    };
  }

  // --- backup ---

  /** With `batch`, progress covers the whole run instead of this one game. */
  #progress(game: Partial<GameRef>, action: Action, batch?: Batch): OnProgress {
    let last = 0;
    return (p) => {
      if (p.done !== p.total && Date.now() - last < 80) return;
      last = Date.now();
      const overall: Partial<CopyProgress> | undefined = batch && { ...batch, done: batch.index + (p.total ? p.done / p.total : 0), total: batch.count };
      this.emit('progress', { appid: game.appid, name: game.name, action, ...p, ...overall });
    };
  }

  async #snapshot(game: Game, located: LocatedSaves, reason: Reason, batch?: Batch) {
    await this.#assertReachable();
    const result = await createSnapshot({
      backupDir: this.settings.backupDir, game, located, reason, keep: this.settings.keep,
      registry: this.sys.registry, parallel: reason === 'auto' ? 2 : 8, onProgress: this.#progress(game, 'backup', batch), accounts: this.accounts.map((a) => a.id),
    });
    if (result.status === 'created') await this.#noteUsed();
    return result;
  }

  /** `wanted` is asked once the game's turn in the queue has come; on false nothing is done. */
  backup(appid: number, reason: Reason = 'manual', batch?: Batch, wanted?: () => Promise<boolean>): Promise<BackupResult> {
    const known = this.games.get(appid);
    return this.#working(reason === 'auto' && known?.status === 'none' ? 'find' : 'backup', known?.game.name ?? '', async () => {
      if (wanted && !await wanted()) return { status: 'unchanged', files: 0 };
      const { game } = this.#state(appid);
      await this.#assertReachable();
      try {
        const located = reason === 'auto' ? await waitUntilSettled(() => this.#locate(game), this.settle) : await this.#locate(game);
        const result = await this.#snapshot(game, located, reason, batch);
        await this.#update(game);
        return { status: result.status, files: result.snapshot?.files.length ?? 0 };
      } catch (e) {
        if (!await this.#look()) { // backups that cannot be reached are shown in their own way
          this.#failed.set(appid, errorMessage(e));
          await this.#update(game).catch(() => {});
        }
        throw e;
      }
    });
  }

  /** Backs up the games that need it. Saves are looked at again first, as they may have changed since the last scan. */
  async backupAll(): Promise<BackupAllResult> {
    await this.#refresh();
    const totals: BackupAllResult = { created: 0, unchanged: 0, empty: 0, failed: [] };
    const states = [...this.games.values()];
    const todo = states.filter(needsBackup).map((s) => s.game);
    totals.unchanged = states.filter((s) => s.status === 'ok').length;
    const count = todo.length;
    for (const [index, game] of todo.entries()) {
      this.emit('progress', { action: 'backup', appid: game.appid, name: game.name, index, count, done: index, total: count });
      try { totals[(await this.backup(game.appid, 'manual', { index, count })).status]++; }
      catch (e) { totals.failed.push({ name: game.name, error: errorMessage(e) }); }
    }
    this.emit('progress', { action: 'backup', done: count, total: count });
    return totals;
  }

  /**
   * Backs up what was played while the app was closed. Games never backed up are left alone, so a whole library
   * is not copied unasked, unless they closed while the backups could not be reached. Games being played are left to
   * the watcher. damaged: the ones in created whose newest backup was damaged.
   */
  async catchUp(shouldStop: () => boolean = () => false): Promise<{ created: string[]; damaged: string[]; failed: BackupAllResult['failed'] }> {
    const created: string[] = [], damaged: string[] = [], failed: BackupAllResult['failed'] = [];
    const stop = () => shouldStop() || !this.settings.autoBackup;
    const due = (s?: GameState) => s?.status === 'changed' || (s?.status === 'never' && Boolean(this.settings.owed?.includes(s.game.appid)));
    const todo = [...this.games.values()].filter(due).map((s) => s.game).sort((a, b) => a.name.localeCompare(b.name));
    const count = todo.length;
    let shown = false, bad = false;
    for (const [index, game] of todo.entries()) {
      if (stop()) break;
      // Asked inside the queue, as settings, saves and running games change while earlier jobs finish.
      const wanted = async () => {
        const state = this.games.get(game.appid);
        if (stop() || !due(state)) return false;
        bad = newestDamaged(state?.backups ?? []);
        const now = await this.sys.readRunningApps(this.#watched()); // the watcher may not have looked yet
        if ([game.appid, ...game.aliases].some((id) => now.has(id))) return false;
        shown = true;
        this.emit('progress', { action: 'backup', appid: game.appid, name: game.name, index, count, done: index, total: count });
        return true;
      };
      try {
        if ((await this.backup(game.appid, 'auto', { index, count }, wanted)).status !== 'created') continue;
        created.push(game.name);
        if (bad) damaged.push(game.name);
      }
      catch (e) { failed.push({ name: game.name, error: errorMessage(e) }); }
    }
    if (shown) this.emit('progress', { action: 'backup', done: count, total: count });
    if (this.settings.owed?.length) await this.#locked(() => this.#save({ owed: this.settings.owed?.filter((id) => this.away !== null || this.games.get(id)?.status === 'never') }));
    return { created, damaged, failed };
  }

  /** Shows whether playing changed the saves, without backing them up. */
  async #recheck(game: Game): Promise<void> {
    await waitUntilSettled(() => this.#locate(game), this.settle);
    await this.#locked(async () => { if (this.games.has(game.appid)) await this.#update(game); });
  }

  /** Looks for the saves of a game that has none yet among the files that changed while it ran. */
  async #learn(game: Game, from?: number): Promise<void> {
    const state = this.games.get(game.appid);
    if (!this.settings.findByPlay || !from || state?.status !== 'none' || state.backups.length) return;
    this.finding = game.name;
    this.emit('activity');
    this.#tell(game, 'find');
    try {
      await new Promise<void>((r) => { setTimeout(r, this.settle.intervalMs ?? 3000); }); // it may still be saving
      await this.#searchChanged(game, { from, to: Date.now() });
    } finally { this.finding = null; this.emit('activity'); }
  }

  async #searchChanged(game: Game, when: { from: number; to: number; updatedAt?: number }): Promise<void> {
    const found = (await savesFromPlaying(game, this.env, { ...when, skip: this.#notSavesOf(game) })).map((s) => s.path);
    await this.#locked(async () => {
      if (!found.length) return;
      const known = this.settings.playSaves?.[game.appid] ?? [];
      await this.#save({ playSaves: { ...this.settings.playSaves, [game.appid]: [...new Set([...found, ...known])].slice(0, 5) } });
      if (this.games.has(game.appid)) await this.#update(game);
    });
  }

  /** Looks for the saves of one game now: in the known places, and else in what changed around the time it was last played. */
  async findSaves(appid: number): Promise<'saves' | 'suggested' | 'none'> {
    const { game } = this.#state(appid);
    await this.#locked(() => this.#update(game));
    if (this.#state(appid).status === 'none' && game.installPath && this.settings.findByPlay) {
      const playedAt = await this.#lastPlayed(game), { updatedAt } = await readTimes(game), since = this.#since.get(appid);
      if (this.isRunning(game) && since) await this.#searchChanged(game, { from: since, to: Date.now() });
      else if (playedAt) await this.#searchChanged(game, { from: playedAt - LONG_SESSION, to: playedAt + 10 * 60_000, updatedAt }); // some games close slowly
    }
    const state = this.#state(appid);
    return state.status !== 'none' ? 'saves' : state.suggested.length ? 'suggested' : 'none';
  }

  async #onExit(id: number): Promise<void> {
    this.#seen.set(id, Date.now());
    let game = [...this.games.values()].map((s) => s.game).find((g) => g.appid === id || g.aliases.includes(id));
    if (!game) { // installed since the last scan
      await this.scan().catch(() => {});
      game = this.games.get(id)?.game;
    }
    if (!game) return;
    await this.#learn(game, this.#since.get(id)).catch(() => {});
    if (!this.settings.autoBackup) { await this.#recheck(game).catch(() => {}); this.#tell(game, null); }
    else await this.autoBackup(game.appid).catch(() => {});
    await this.#checkMissing(game).catch(() => {});
  }

  /** Lets the window show what goes on after a game closed, also before there is anything to copy. null: it is over. */
  #tell({ appid, name }: GameRef, action: 'find' | 'backup' | null): void {
    this.emit('progress', { action: action ?? 'backup', appid, name, done: 0, total: action ? null : 0 });
  }

  /** The backup after a game closes, and its second try. How it went is told through events. */
  async autoBackup(appid: number): Promise<void> {
    const { game } = this.#state(appid), ref: GameRef = { appid, name: game.name };
    const begin = async () => { this.#tell(ref, this.#state(appid).status === 'none' ? 'find' : 'backup'); this.emit('auto-backup-start', ref); return true; }; // not before its turn has come
    try { this.emit('auto-backup', { ...ref, ...(await this.backup(appid, 'auto', undefined, begin)) }); }
    catch (e) {
      if (await this.findBackups()) this.emit('auto-backup', { ...ref, status: 'failed', error: errorMessage(e) });
      else await this.#owe(game);
    } finally { this.#tell(ref, null); }
  }

  /** Says that a game could not be backed up, and remembers it for when the backups are back. Games without saves stay silent. */
  async #owe(game: Game): Promise<void> {
    await this.#recheck(game);
    if (this.games.get(game.appid)?.status !== 'away') { this.emit('auto-backup', { appid: game.appid, name: game.name, status: 'empty', files: 0 }); return; }
    await this.#locked(() => this.#save({ owed: [...new Set([...this.settings.owed ?? [], game.appid])] }));
    this.emit('auto-backup', { appid: game.appid, name: game.name, status: 'away' });
  }

  /**
   * Warns when a game closes with nothing left on this PC although it has a backup of its own. Only asked on close:
   * uninstalled games normally have no saves. An unreachable backup drive shows no backups, so nothing is guessed.
   */
  #checkMissing(game: Game): Promise<void> {
    return this.#locked(async () => {
      if (!this.games.has(game.appid)) return;
      const state = await this.#inspect(game);
      if (state.status !== 'none' || !latestBackup(state.backups)) return;
      this.#missing.add(game.appid);
      this.games.set(game.appid, { ...state, missing: true });
      this.emit('changed');
      this.emit('saves-missing', { appid: game.appid, name: game.name });
    });
  }

  // --- restore ---

  /** Asks Steam now, as the watcher looks only every few seconds. */
  async #playing(game: Game): Promise<boolean> {
    const now = await this.sys.readRunningApps(this.#watched());
    return [game.appid, ...game.aliases].some((id) => now.has(id));
  }

  #named(id: number): Account { return { id, name: this.accounts.find((a) => a.id === id)?.name ?? '' }; }

  #accountsIn(snapshot: Snapshot): number[] { return snapshotAccounts(snapshot, this.accounts.map((a) => a.id)); }

  /** Loads a snapshot, narrowed to one account's files when they are being moved to another account. */
  async #prepare(game: Game, id: string, move?: Move): Promise<{ snapshot: Snapshot; sources: number[]; allowed?: LocationChecker; move?: Move }> {
    const full = await getSnapshot(this.settings.backupDir, game, id);
    if (full.damaged) throw new Error(DAMAGED);
    const sources = this.#accountsIn(full);
    const allowed = full.reason === 'imported' ? await saveLocationChecker(game, this.env, this.#sources(game)) : undefined;
    if (!move) return { snapshot: full, sources, allowed };
    if (!sources.includes(move.from) || !this.accounts.some((a) => a.id === move.to)) throw new Error('Choose an account that has signed in to Steam on this PC.');
    return { snapshot: { ...full, files: filesOfAccount(full, move.from, sources) }, sources, allowed, move: move.from === move.to ? undefined : move };
  }

  /** Who a backup belongs to, and who it can be restored for. */
  async backupAccounts(appid: number, id: string): Promise<BackupAccounts> {
    const { game } = this.#state(appid);
    const sources = this.#accountsIn(await getSnapshot(this.settings.backupDir, game, id));
    const active = await this.sys.readActiveAccount?.().catch(() => null) ?? null;
    return { sources: sources.map((s) => this.#named(s)), targets: this.accounts, active: this.accounts.some((a) => a.id === active) ? active : null };
  }

  /** What a restore would do, for the confirmation dialog. */
  async previewRestore(appid: number, id: string, requested?: Move): Promise<RestorePreview> {
    const { game, steamCloud } = this.#state(appid);
    const { snapshot, allowed, move } = await this.#prepare(game, id, requested);
    const files = await planRestore(snapshot, game, this.env, { move, allowed });
    let replaces = 0, currentSavedAt = 0, backupSavedAt = 0;
    for (const f of files) {
      const now = await fs.stat(f.target).catch(() => null);
      backupSavedAt = Math.max(backupSavedAt, f.mtimeMs);
      if (now) { replaces++; currentSavedAt = Math.max(currentSavedAt, Math.trunc(now.mtimeMs)); }
    }
    const now = move ? null : await this.#locate(game);
    const holds = async (s: Snapshot) => now !== null && holdsSaves(s, now, this.sys.registry).catch(() => false); // in use: not known to be the same
    const identical = await holds(snapshot);
    return { createdAt: snapshot.createdAt, files: files.length, registry: snapshot.registry.length, replaces, currentSavedAt, backupSavedAt, steamCloud, playing: await this.#playing(game),
      identical, currentIn: identical || !replaces ? null : (await this.#alreadyIn(game, await this.#withTargets(await this.#locate(game), snapshot, targetsOf(files, game, this.env))))?.createdAt ?? null,
      ownerInside: move !== undefined && await mentionsAccount(files.map((f) => f.stored), move.from) };
  }

  /** The newest backup that already holds the saves a restore would overwrite, so switching between backups makes no copies. */
  async #alreadyIn(game: Game, saves: LocatedSaves): Promise<Snapshot | null> {
    for (const s of await listSnapshots(this.settings.backupDir, game)) {
      if (s.damaged) continue;
      if (await holdsSaves(s, saves, this.sys.registry).catch(() => false) && await findProblem(s, false).catch(() => true) === null) return s;
    }
    return null;
  }

  /** Everything the locator sees now, plus anything else a restore would overwrite. */
  async #withTargets(located: LocatedSaves, snapshot: Snapshot, targets: (PortablePath & { abs: string })[]): Promise<LocatedSaves> {
    const seen = new Set(located.files.map((f) => f.abs.toLowerCase()));
    for (const t of targets) {
      if (seen.has(t.abs.toLowerCase())) continue;
      const st = await fs.stat(t.abs).catch(() => null);
      if (st?.isFile()) located.files.push({ ...t, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) });
    }
    for (const r of snapshot.registry) {
      if (!located.registry.some((k) => k.toLowerCase() === r.key.toLowerCase()) && await this.sys.registry.exists(r.key)) located.registry.push(r.key);
    }
    return located;
  }

  /** playing: the user was told that the game is running. 'in use': it has its saves open, so nothing was changed. */
  restore(appid: number, id: string, requested?: Move, playing = false): Promise<RestoreResult | 'in use'> {
    return this.#working('restore', this.games.get(appid)?.game.name ?? '', async () => {
      const { game } = this.#state(appid);
      const running = await this.#playing(game);
      if (running && !playing) throw new Error(`${game.name} has started. Choose Restore again.`);
      const { snapshot, allowed, move } = await this.#prepare(game, id, requested);
      let kept = false;
      const result = await restoreSnapshot({
        snapshot, move, allowed, game, env: this.env, registry: this.sys.registry, onProgress: this.#progress(game, 'restore'),
        backupCurrent: async (targets) => {
          const saves = await this.#withTargets(await this.#locate(game), snapshot, targets);
          if (!await this.#alreadyIn(game, saves)) kept = (await this.#snapshot(game, saves, 'pre-restore')).status === 'created';
        },
      }).catch((e: unknown) => { if (running && isLocked(e)) return null; throw e; });
      await this.#update(game);
      if (!result) return 'in use';
      return { restored: result.restored, kept, active: !move && this.#state(appid).active !== null };
    });
  }

  // --- sharing ---

  /** Writes one backup to a single file. With an account, only that account's saves are included. */
  share(appid: number, id: string, account: number | undefined, outFile: string): Promise<void> {
    return this.#locked(async () => {
      const { game } = this.#state(appid);
      const snapshot = await getSnapshot(this.settings.backupDir, game, id);
      if (snapshot.damaged) throw new Error('This backup is damaged, so it cannot be shared.');
      const sources = this.#accountsIn(snapshot);
      const owner = sources.length > 1 ? sources.find((s) => s === account) : sources[0];
      if (sources.length && owner === undefined) throw new Error('Choose whose saves to share.');
      const files = owner === undefined ? snapshot.files : filesOfAccount(snapshot, owner, sources);
      if (files.some((f) => f.root.startsWith('drive_'))) throw new Error('This backup includes a folder you added yourself outside the usual places, so it cannot be shared.');
      await exportShare({ ...snapshot, files }, owner === undefined ? [] : [owner], outFile);
    });
  }

  async importFile(file: string): Promise<GameRef & { id: string }> {
    const result = await this.#locked(async () => { await this.#assertReachable(); return importSnapshot({
      backupDir: this.settings.backupDir, file,
      nameFor: ({ appid, name }) => this.games.get(appid)?.game.name ?? cleanName(this.appinfo.get(appid)?.name || (this.manifest.games[appid]?.[0]?.name ?? name)),
    }); });
    await this.scan();
    return result;
  }

  pin(appid: number, id: string, pinned: boolean): Promise<void> {
    return this.#locked(async () => {
      const { game } = this.#state(appid);
      if (pinned && (await getSnapshot(this.settings.backupDir, game, id)).damaged) throw new Error('This backup is damaged, so it cannot be pinned.');
      await setPinned(this.settings.backupDir, game, id, pinned);
      await this.#update(game);
    });
  }

  async snapshotDir(appid: number, id: string): Promise<string> { return (await getSnapshot(this.settings.backupDir, this.#state(appid).game, id)).dir; }

  async backupsDir(appid: number): Promise<string> { return gameFolder(this.settings.backupDir, this.#state(appid).game); }

  // --- checking ---

  /** Reads every backup again and marks the damaged ones. Asking while it runs joins the same check. */
  checkBackups(): Promise<CheckResult> {
    return (this.#checking ??= this.#check().finally(() => {
      this.#checking = null;
      this.checkState.running = null;
      this.emit('progress', { action: 'check', done: 0, total: 0 });
      this.emit('changed');
    }));
  }

  /** The same for one game, to see whether a file that was put back is the right one. */
  async checkGame(appid: number): Promise<CheckResult> {
    const { game } = this.#state(appid);
    try {
      const result = await this.#check(game);
      const { last } = this.checkState; // Settings must not contradict the game's page
      if (last && !result.unreadable) last.damaged = [...last.damaged.filter((b) => b.appid !== appid), ...result.damaged];
      return result;
    } finally {
      this.emit('progress', { action: 'check', appid, name: game.name, only: true, done: 0, total: 0 });
      this.emit('changed');
    }
  }

  /** Ends a running check after the backup it is reading. */
  stopCheck(): void { this.#checkStopped = true; }

  /** The queue is taken for one backup at a time, so a backup after closing a game does not wait for all the reading. */
  async #check(only?: GameRef): Promise<CheckResult> {
    const { backupDir } = this.settings;
    const all = await this.#locked(async () => {
      await this.#assertReachable();
      const found: Snapshot[] = [];
      for (const game of only ? [only] : await listBackedUpGames(backupDir)) found.push(...await listSnapshots(backupDir, game));
      return found;
    });
    const result: CheckResult = { checked: 0, damaged: [], unreadable: 0 };
    for (const [done, { appid, id, dir, createdAt, name: saved }] of all.entries()) {
      if (this.#checkStopped) return result;
      if (this.settings.backupDir !== backupDir) throw new Error('The backup location changed, so the check stopped. Check again.');
      const name = this.games.get(appid)?.game.name ?? saved;
      if (!only) {
        this.checkState.running = { done, total: all.length };
        if (!done) this.emit('changed');
      }
      this.emit('progress', { action: 'check', appid, name, only: Boolean(only), done, total: all.length });
      const outcome = await this.#working('check', name, () => this.#checkOne(backupDir, { appid, name: saved }, id, dir));
      if (outcome === 'unreadable') result.unreadable++;
      else if (outcome !== 'gone') result.checked++;
      if (outcome === 'damaged') result.damaged.push({ appid, name, id, createdAt });
    }
    if (!only) this.checkState.last = { ...result, at: Date.now() };
    return result;
  }

  /** Must be called from the queue. The only thing written is the damaged mark. */
  async #checkOne(backupDir: string, game: GameRef, id: string, dir: string): Promise<'fine' | 'damaged' | 'unreadable' | 'gone'> {
    let problem: Problem | null, before: Snapshot;
    try {
      const snapshot = (await listSnapshots(backupDir, game)).find((s) => s.id === id);
      // Removed since the check began, unless the whole location can no longer be reached.
      if (!snapshot) return await exists(backupDir) && !await exists(dir) ? 'gone' : 'unreadable';
      problem = await findProblem(snapshot, true);
      if (problem) await fs.access(win.join(dir, 'snapshot.json')); // files "missing" because the drive was unplugged are not damage
      before = snapshot;
    } catch { return 'unreadable'; }
    if (Boolean(problem) !== (before.damaged === true) || !isDeepStrictEqual(problem ?? undefined, before.problem)) await this.#mark(backupDir, game, id, problem).catch(() => {}); // a drive that cannot be written to: the result still says what was found
    return problem ? 'damaged' : 'fine';
  }

  async #mark(backupDir: string, game: GameRef, id: string, problem: Problem | null): Promise<void> {
    await setDamaged(backupDir, game, id, problem);
    const state = this.games.get(game.appid);
    if (state) await this.#update(state.game);
  }

  /**
   * Notices missing and cut short files without reading every backup, so it can run on every start and Rescan. Returns
   * what was not known to be damaged before. recheck: also reads the ones already marked, in case they were put right.
   */
  async quickLook({ recheck = false }: { recheck?: boolean } = {}): Promise<DamagedBackup[]> {
    const found: DamagedBackup[] = [];
    if (this.#checking) return found; // it sees all of this and more
    const { backupDir } = this.settings;
    const games = await this.#locked(() => listBackedUpGames(backupDir));
    for (const game of games) {
      if (this.#checkStopped || this.settings.backupDir !== backupDir) break;
      await this.#locked(async () => { // one game at a time, so nothing waits long
        for (const s of await listSnapshots(backupDir, game)) {
          const ref = { appid: s.appid, name: this.games.get(s.appid)?.game.name ?? s.name, id: s.id, createdAt: s.createdAt };
          try {
            const fixed = s.damaged && recheck && await isIntact(s);
            const problem = fixed ? null : await findProblem(s, false);
            if (!fixed) {
              if (!problem) continue;
              if (s.damaged && (s.problem?.changed || isDeepStrictEqual(problem, s.problem))) continue; // nothing new to say
              await fs.access(win.join(s.dir, 'snapshot.json')); // files "missing" because the drive was unplugged are not damage
            }
            await this.#mark(backupDir, s, s.id, problem);
            if (s.damaged && problem) continue;
          } catch { continue; } // not readable or writable now: nothing is claimed
          if (!s.damaged) found.push(ref);
          const { last } = this.checkState; // Settings must not contradict the game's page
          if (last) last.damaged = [...last.damaged.filter((b) => b.appid !== s.appid || b.id !== s.id), ...(s.damaged ? [] : [ref])];
        }
      });
    }
    if (found.length) this.emit('backups-damaged', found);
    return found;
  }

  // --- cleanup and Trash ---

  async #readTrash(): Promise<void> {
    try { this.trash = await trashItems(this.settings.backupDir); } catch { this.trash = []; } // drive missing
  }

  /** Moves backups to the Trash. Checked against what is on disk right now: one refused id and nothing moves. */
  deleteBackups(appid: number, ids: string[]): Promise<{ deleted: number; inUse: string[] }> {
    return this.#locked(async () => {
      const { game } = this.#state(appid);
      const snaps = await listSnapshots(this.settings.backupDir, game);
      const wanted = new Set(ids);
      const chosen = snaps.filter((s) => wanted.has(s.id));
      if (!chosen.length || chosen.length !== wanted.size) throw new Error('Some of these backups no longer exist, so nothing was deleted.');
      if (chosen.some((s) => keptBecause(snaps, s))) throw new Error('Your latest backup and pinned backups are kept, so nothing was deleted.');
      let deleted = 0;
      const inUse: string[] = [];
      try {
        for (const s of [...chosen].reverse()) {
          try { await moveToTrash(this.settings.backupDir, s); } catch (e) {
            if (!(e instanceof FolderInUse)) throw e;
            inUse.push(s.id); // the others can still go
            continue;
          }
          deleted++; this.#forgetDamage(s);
        }
      } catch (e) {
        const done = deleted ? `Only ${deleted} of ${chosen.length} backups were moved to the Trash` : 'Nothing was deleted';
        throw new Error(`${done}: ${errorMessage(e)}`, { cause: e });
      } finally {
        await this.#readTrash();
        await this.#update(game);
      }
      return { deleted, inUse };
    });
  }

  /** Settings no longer lists a damaged backup that was deleted. */
  #forgetDamage(s: Snapshot): void {
    const { last } = this.checkState;
    const left = last?.damaged.filter((b) => b.appid !== s.appid || b.id !== s.id);
    if (!last || !left || left.length === last.damaged.length) return;
    last.damaged = left;
    last.checked--;
  }

  /** Puts a backup back with its game. The current saves are not touched. */
  async recoverBackup(appid: number, id: string): Promise<{ name: string; pinned: boolean } | 'in use'> {
    const result = await this.#locked(async () => {
      const found = (await listTrash(this.settings.backupDir)).find((s) => s.appid === appid && s.id === id);
      if (!found) throw new Error('That backup is no longer in the Trash.');
      let pinned: boolean;
      try { pinned = await recoverFromTrash(this.settings.backupDir, found, this.settings.keep); } catch (e) {
        if (e instanceof FolderInUse) return null;
        throw e;
      }
      await this.#readTrash();
      const state = this.games.get(appid);
      if (state) await this.#update(state.game);
      return { name: state?.game.name ?? found.name, pinned, listed: Boolean(state) };
    });
    if (!result) return 'in use';
    if (!result.listed) await this.scan(); // the game had vanished from the list
    return { name: result.name, pinned: result.pinned };
  }

  /** The only way to delete for good by hand. Only what was shown goes, so a backup deleted meanwhile survives. */
  emptyTrash(backups: TrashRef[]): Promise<EmptyResult> {
    return this.#locked(async () => {
      const key = (b: TrashRef) => `${b.appid}/${b.id}`;
      const wanted = new Set(backups.map(key));
      const result: EmptyResult = { deleted: 0, bytes: 0, failed: 0, error: '' };
      for (const s of await listTrash(this.settings.backupDir)) {
        if (!wanted.has(key(s))) continue;
        try { await removeTrashed(this.settings.backupDir, s); result.deleted++; result.bytes += s.totalBytes; }
        catch (e) { result.failed++; result.error = errorMessage(e); }
      }
      await this.#readTrash();
      this.emit('changed');
      return result;
    });
  }

  purgeTrash(now = Date.now()): Promise<number> {
    return this.#locked(async () => {
      const removed = await purgeTrash(this.settings.backupDir, now);
      if (removed) { await this.#readTrash(); this.emit('changed'); }
      return removed;
    });
  }

  hideWarning(target: number | 'drive'): Promise<void> {
    return this.#locked(async () => {
      if (target === 'drive') await this.#save({ hiddenDriveWarning: true });
      else {
        const { game, backups } = this.#state(target);
        await this.#save({ hiddenGameWarnings: { ...this.settings.hiddenGameWarnings, [game.appid]: totalSize(backups) } });
      }
      this.emit('changed');
    });
  }

  // --- settings ---

  async #save(patch: Partial<Settings>): Promise<void> {
    this.settings = { ...this.settings, ...patch };
    await writeJson(this.settingsFile, this.settings);
  }

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    const next: Partial<Settings> = {};
    if (typeof patch.autoBackup === 'boolean') next.autoBackup = patch.autoBackup;
    if (typeof patch.trayHintShown === 'boolean') next.trayHintShown = patch.trayHintShown;
    if (typeof patch.startWithWindows === 'boolean') next.startWithWindows = patch.startWithWindows;
    if (typeof patch.findByPlay === 'boolean') next.findByPlay = patch.findByPlay;
    if (typeof patch.findByName === 'boolean') next.findByName = patch.findByName;
    if (CORNERS.some(([c]) => c === patch.cardCorner)) next.cardCorner = patch.cardCorner;
    if (patch.keep !== undefined) {
      if (!Number.isInteger(patch.keep) || patch.keep < 1 || patch.keep > 100) throw new Error('Keep between 1 and 100 backups.');
      next.keep = patch.keep;
    }
    await this.#locked(async () => {
      await this.#save(next);
      if (next.findByPlay === undefined && next.findByName === undefined) return;
      for (const s of this.games.values()) if (s.status === 'none' && !s.missing) s.suggested = await this.#suggest(s.game);
    });
    this.emit('changed');
  }

  /** Checks a chosen folder and reports what is stored in the current one. */
  async planLocation(folder: string): Promise<LocationPlan> {
    let dir = win.normalize(folder).replace(/(?<!:)\\+$/, '');
    if (!/^[a-z]:\\/i.test(dir)) throw new Error('Choose a folder on a local drive.');
    if (win.parse(dir).root === dir) dir = win.join(dir, 'GameSaves'); // keep a whole drive tidy
    const now = this.settings.backupDir;
    if (dir.toLowerCase() === now.toLowerCase()) throw new Error('Your backups are already kept there.');
    if (isInside(dir.toLowerCase(), now.toLowerCase())) throw new Error('Choose a folder that is not inside the current backup location.');
    for (const s of this.games.values()) {
      const inside = [s.game.installPath, ...s.folders.map((f) => f.path)].filter((p) => p !== null)
        .some((p) => p.toLowerCase() === dir.toLowerCase() || isInside(dir.toLowerCase(), p.toLowerCase()));
      if (inside) throw new Error(`That folder is inside ${s.game.name}'s own files. Choose another one.`);
    }
    const count = (at: string): Promise<Stored> => measureBackups(at).catch(() => ({ games: 0, snapshots: 0, bytes: 0 })); // old drive is gone: nothing to move
    const away = await this.#look();
    return { dir, from: now, away, found: await count(dir), ...await count(now) };
  }

  /** Switches location. With move, the old copies are removed only after every file is checked in the new place. */
  async changeLocation(folder: string, move: boolean): Promise<LocationResult> {
    const { dir, from } = await this.planLocation(folder);
    const result = await this.#working('move', 'your backups', async () => {
      await fs.mkdir(dir, { recursive: true });
      const probe = win.join(dir, `.gamesaver-${process.pid}.tmp`);
      try { await fs.writeFile(probe, ''); await fs.rm(probe); } catch { throw new Error('Game Saver cannot write to that folder. Choose another one.'); }
      const copied = move ? await copyBackups(from, dir, this.#progress({ name: 'your backups' }, 'move')) : null;
      await this.#save({ backupDir: dir });
      this.checkState.last = null; // it was about the old location
      let leftovers = false;
      await copied?.cleanup().catch(() => { leftovers = true; });
      return { dir, moved: copied?.moved ?? 0, leftovers };
    });
    await this.scan();
    return result;
  }

  /** What to ask when a game closes whose saves are not known. null when they are, or when it has a backup: missing saves have their own warning. */
  askAboutNoSaves(appid: number): 'none' | 'suggested' | null {
    const state = this.games.get(appid);
    if (this.away || state?.status !== 'none' || state.backups.length) return null;
    return state.suggested.length ? 'suggested' : 'none';
  }

  /** The suggestion with this path, so that nothing else can be opened or used through it. */
  suggestion(appid: number, place: string): SuggestedSave {
    const found = this.#state(appid).suggested.find((s) => s.path === place);
    if (!found) throw new Error('That suggestion is no longer there. Rescan and try again.');
    return found;
  }

  #foundBy(appid: number): Record<string, 'played' | 'name'> {
    const has = (list: string[] | undefined, p: string) => list?.some((x) => x.toLowerCase() === p.toLowerCase());
    const found: Record<string, 'played' | 'name'> = {};
    for (const p of this.settings.customFolders[appid] ?? []) {
      if (has(this.settings.playSaves?.[appid], p)) found[p] = 'played';
      else if (has(this.settings.namedSaves?.[appid], p)) found[p] = 'name';
    }
    return found;
  }

  async useSuggestion(appid: number, place: string): Promise<void> {
    const { files, played } = this.suggestion(appid, place);
    if (!played) await this.#locked(() => this.#save({ namedSaves: { ...this.settings.namedSaves, [appid]: [...new Set([...(this.settings.namedSaves?.[appid] ?? []), place])] } }));
    if (files) return this.addFolder(appid, place);
    return this.#locked(async () => {
      const { game } = this.#state(appid), list = this.settings.customFolders[appid] ?? [];
      if (!list.includes(place)) await this.#save({ customFolders: { ...this.settings.customFolders, [appid]: [...list, place] } });
      await this.#update(game);
    });
  }

  hideSuggestion(appid: number, place: string): Promise<void> {
    return this.#locked(async () => {
      this.suggestion(appid, place);
      await this.#save({ notSaves: { ...this.settings.notSaves, [appid]: [...(this.settings.notSaves?.[appid] ?? []), place] } });
      await this.#update(this.#state(appid).game);
    });
  }

  addFolder(appid: number, folder: string): Promise<void> {
    return this.#locked(async () => {
      const { game } = this.#state(appid);
      const dir = win.normalize(folder).replace(/(?<!:)\\+$/, '');
      const backups = this.settings.backupDir.toLowerCase(), d = dir.toLowerCase();
      if (isTooBroad(dir, this.env, game)) throw new Error("That folder is too general. Choose the game's own save folder inside it.");
      if (d === backups || isInside(d, backups) || isInside(backups, d)) throw new Error('That folder overlaps your backup location.');
      const list = this.settings.customFolders[game.appid] ?? [];
      if (!list.some((p) => p.toLowerCase() === d)) {
        await this.#save({ customFolders: { ...this.settings.customFolders, [game.appid]: [...list, dir] } });
      }
      await this.#update(game);
    });
  }

  removeFolder(appid: number, folder: string): Promise<void> {
    return this.#locked(async () => {
      const { game } = this.#state(appid);
      const { [game.appid]: list = [], ...others } = this.settings.customFolders;
      const left = list.filter((p) => p !== folder);
      await this.#save({ customFolders: left.length ? { ...others, [game.appid]: left } : others });
      await this.#update(game);
    });
  }
}
