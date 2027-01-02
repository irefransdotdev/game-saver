// What the window can ask the app to do. Both sides are checked against this list.
import type { AutoBackupResult, BackupAccounts, BackupAllResult, BackupResult, CheckResult, CheckState, EmptyResult, GameRef, LibraryView, LocationPlan, LocationResult, Move, Progress, RestorePreview, RestoreResult, Settings, TrashRef, UpdateState } from './types.ts';

export interface ReadyView extends LibraryView {
  ready: true;
  version: string;
  update: UpdateState;
  /** Not there while showing last time's list. */
  check?: CheckState;
  /** Showing last time's list while this start's check is still running. */
  refreshing?: boolean;
  progress?: Progress | null;
}
export interface StartingView { ready: false; error: string | null; progress: Progress | null }

export interface Api {
  view(): ReadyView | StartingView;
  retry(): void;
  cacheSize(): number;
  clearCache(): void;
  rescan(): void;
  refreshDatabase(): void;
  backup(appid: number): BackupResult;
  backupAll(): BackupAllResult;
  backupAccounts(appid: number, id: string): BackupAccounts;
  previewRestore(appid: number, id: string, move?: Move): RestorePreview;
  restore(appid: number, id: string, move?: Move, playing?: boolean): RestoreResult | 'in use';
  /** Starts an installed game through Steam. */
  play(appid: number): void;
  /** The file's name, or null when cancelled. */
  share(appid: number, id: string, account?: number): string | null;
  importShare(): (GameRef & { id: string }) | null;
  pin(appid: number, id: string, pinned: boolean): void;
  /** Reads every backup again and marks the damaged ones. */
  checkBackups(): CheckResult;
  checkGame(appid: number): CheckResult;
  updateSettings(patch: Partial<Settings>): void;
  /** Moves backups to the Trash. All or none are accepted: the latest and pinned ones are refused. */
  deleteBackups(appid: number, ids: string[]): { deleted: number; inUse: string[] };
  recoverBackup(appid: number, id: string): { name: string; pinned: boolean } | 'in use';
  /** Deletes for good, and only the ones named. */
  emptyTrash(backups: TrashRef[]): EmptyResult;
  /** Hides a space warning, of one game by app ID or of the drive. */
  hideWarning(target: number | 'drive'): void;
  /** Looks again for backups that could not be reached. True when they are there. */
  findBackups(): boolean;
  /** null when cancelled, or when the chosen folder turned out to be the one in use. */
  pickLocation(): LocationPlan | null;
  changeLocation(dir: string, move: boolean): LocationResult;
  /** False when cancelled. */
  addFolder(appid: number): boolean;
  removeFolder(appid: number, folder: string): void;
  openSaveFolder(appid: number, index: number): void;
  /** Opens the folder the game is installed in. */
  openGameFolder(appid: number): void;
  openBackup(appid: number, id: string): void;
  /** Opens the folder that holds all backups of one game. */
  openBackups(appid: number): void;
  openBackupDir(): void;
  checkForUpdates(): void;
  /** Downloads the newer version, then restarts into it. */
  installUpdate(): void;
  /** Shows what is new in the newest version known, in the browser. */
  openRelease(): void;
  openProject(): void;
}

/** Messages from the app to the window. */
export interface Messages {
  changed: undefined;
  progress: Progress;
  'auto-backup': AutoBackupResult;
  update: UpdateState;
  /** Show a page, e.g. 'settings' or 'game-500'. */
  go: string;
  'saves-missing': { appid: number; name: string };
}

export interface Saver {
  call<K extends keyof Api>(name: K, ...args: Parameters<Api[K]>): Promise<ReturnType<Api[K]>>;
  on<K extends keyof Messages>(channel: K, fn: (data: Messages[K]) => void): void;
}
