// Shapes shared by the whole app, the window included. Types only: nothing here exists at run time.

/** Windows folders and launchers on this PC. null means it is missing. */
export interface Env {
  home: string;
  userName: string;
  documents: string | null;
  savedGames: string | null;
  localAppData: string | null;
  localLow: string | null;
  roaming: string | null;
  programData: string | null;
  publicDir: string | null;
  winDir: string | null;
  steamPath: string | null;
  ubisoftPath: string | null;
  /** Only set by tests; normally worked out from the game's drive. */
  cpySaves?: string;
}

/** Where the search for unknown saves looks. Shown in Settings. */
export interface SearchedFolders {
  folders: string[];
  /** These hold the folders of all installed games. Only the folder of the game itself is searched. */
  games: string[];
  /** Holds a folder for each account and game. Only those of the game itself are searched. */
  steam: string | null;
  /** New folders in here are searched too. */
  home: string;
}

export interface Drive { letter: string; freeBytes: number }

export interface GameRef { appid: number; name: string }

export interface Game extends GameRef {
  /** null when the game is not installed. */
  installPath: string | null;
  library: string | null;
  /** App IDs that share this game's install folder. */
  aliases: number[];
}

export interface Account { id: number; name: string }

/** Restore one account's saves for another. */
export interface Move { from: number; to: number }

/** A location that means the same on every PC: a named root plus a path with forward slashes. */
export interface PortablePath { root: string; rel: string }

export interface LocatedFile extends PortablePath { abs: string; size: number; mtimeMs: number }

export interface StoredFile extends PortablePath { size: number; mtimeMs: number; sha256: string }

export interface StoredKey { key: string; file: string; sha256: string }

export interface SaveFolder { path: string; sources: string[] }

export interface LocatedSaves { files: LocatedFile[]; registry: string[] }

export type Reason = 'manual' | 'auto' | 'pre-restore' | 'imported';

/** What is written to snapshot.json. */
/** How many stored files are wrong, and the first few names. changed is only known after reading them all. */
export interface Problem { missing: number; incomplete: number; changed: number; names: string[] }

export interface SnapshotData extends GameRef {
  version: 1;
  createdAt: number;
  reason: Reason;
  pinned: boolean;
  totalBytes: number;
  files: StoredFile[];
  registry: StoredKey[];
  accounts?: number[];
  /** When a shared save was first backed up by the person who shared it. */
  originalCreatedAt?: number;
  /** Set when a check found stored files missing or changed. */
  damaged?: boolean;
  /** What is wrong with it. Backups marked by an older version do not have it. */
  problem?: Problem;
  /** When it was moved to the Trash. */
  deletedAt?: number;
}

export interface Snapshot extends SnapshotData { id: string; dir: string }

/** total is null while there is no way to tell how much is left; done === total means finished. */
export interface Count { done: number; total: number | null }
export type OnProgress = (count: { done: number; total: number }) => void;

export type Action = 'backup' | 'restore' | 'move' | 'check' | 'find';
export type ScanStep = 'library' | 'check' | 'download' | 'prepare' | 'games' | 'end';
export interface ScanProgress extends Count { action: 'scan'; step: ScanStep }
/** only: a check of just this game. */
export interface CopyProgress extends Count { action: Action; appid?: number; name?: string; index?: number; count?: number; only?: boolean }
export type Progress = ScanProgress | CopyProgress;

export interface RegistryAccess {
  exists(key: string): Promise<boolean>;
  export(key: string, file: string): Promise<void>;
  import(file: string): Promise<void>;
}

/** Everything the app asks Windows and Steam, so tests can replace it. */
export interface SystemAccess {
  readSystemEnv(): Promise<Env>;
  readRunningApps(watched?: number[]): Promise<Set<number>>;
  registry: RegistryAccess;
  listDrives?(): Promise<Drive[]>;
  readActiveAccount?(): Promise<number | null>;
}

export interface ManifestEntry { name: string; files: string[]; registry: string[]; primary: boolean }
export type ManifestGames = Record<number, ManifestEntry[]>;
export interface Manifest { games: ManifestGames; total: number; checkedAt: number; error: string | null }

export type Corner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export interface Settings {
  backupDir: string;
  keep: number;
  autoBackup: boolean;
  startWithWindows: boolean;
  /** Where on the screen the backup after a game closes is shown. */
  cardCorner: Corner;
  /** For games without known saves: suggest folders that changed when they were played. */
  findByPlay: boolean;
  /** And folders named like them. */
  findByName: boolean;
  /** Folders the user added, by app ID. */
  customFolders: Record<number, string[]>;
  trayHintShown?: boolean;
  /** Folders that changed while a game without known saves was running, by app ID. */
  playSaves?: Record<number, string[]>;
  /** Folders the user chose that were suggested for their name, by app ID. */
  namedSaves?: Record<number, string[]>;
  /** Suggested folders that are not the game's saves, by app ID. */
  notSaves?: Record<number, string[]>;
  /** How big each game's backups were when its space warning was hidden, by app ID. */
  hiddenGameWarnings?: Record<number, number>;
  /** Set until the backup drive has room again. */
  hiddenDriveWarning?: boolean;
  /** The location that is known to have held backups, so a folder that is gone can be told from one not made yet. */
  usedBackupDir?: string;
  /** Games that closed while the backups could not be reached and have no backup yet, by app ID. */
  owed?: number[];
}

/** off: this copy cannot update itself. version: the newer one, when there is one. */
export interface UpdateState {
  status: 'off' | 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'installing';
  version: string | null;
  percent: number;
  checkedAt: number | null;
}

export interface BackupInfo {
  id: string;
  createdAt: number;
  reason: Reason;
  pinned: boolean;
  bytes: number;
  files: number;
  originalCreatedAt?: number;
  damaged: boolean;
  problem?: Problem;
}

/** Why the backups cannot be reached: the drive is not there, or only the folder is gone. */
export type Away = 'drive' | 'folder';

/** A folder named like the game, or a registry key of it, that may hold its saves. files is 0 for a registry key. */
export interface SuggestedSave { path: string; files: number; bytes: number; changedAt: number; /** It changed while the game was running. */ played?: boolean }

export interface GameStatus {
  files: number;
  registry: number;
  bytes: number;
  folders: SaveFolder[];
  /** away: there are saves, but the backups cannot be reached, so it is not known if they are backed up. */
  status: 'none' | 'ok' | 'changed' | 'never' | 'away';
  steamCloud: boolean;
  backups: BackupInfo[];
  /** The backup that matches the saves on this PC, or null when they are not backed up. */
  active: string | null;
  /** The saves were gone when the game last closed, although there is a backup. */
  missing: boolean;
  /** Only for an installed game without known saves. Not used until the user says so. */
  suggested: SuggestedSave[];
  /** When it was last played, 0 for never or not known. */
  playedAt?: number;
  /** Why the last backup failed, until one works or none is needed. */
  failed?: string;
}

export interface GameView extends GameStatus, GameRef {
  installed: boolean;
  /** Where the game itself is, null when it is not installed. */
  installPath: string | null;
  running: boolean;
  customFolders: string[];
  /** Why the ones in customFolders were suggested, for those that were. */
  foundBy?: Record<string, 'played' | 'name'>;
}

/** A backup in the Trash. deletedAt is null when its date cannot be read: it is then never removed by itself. */
export interface TrashItem extends GameRef {
  id: string;
  createdAt: number;
  deletedAt: number | null;
  reason: Reason;
  pinned: boolean;
  bytes: number;
  damaged: boolean;
}
export type TrashRef = Pick<TrashItem, 'appid' | 'id'>;
/** failed: how many could not be deleted, with the last reason in error. */
export interface EmptyResult { deleted: number; bytes: number; failed: number; error: string }

export interface LibraryView {
  away: Away | null;
  trash: TrashItem[];
  /** The backup drive's size, null when it is not available. */
  totalBytes: number | null;
  games: GameView[];
  settings: Settings;
  freeBytes: number | null;
  warnings: string[];
  database: { games: number; checkedAt: number };
}

/** kept: what was there before is now in a new backup. active: the saves match the restored backup, so nothing else was left beside it. */
export interface RestoreResult { restored: number; kept: boolean; active: boolean }
export interface BackupResult { status: 'created' | 'unchanged' | 'empty'; files: number }
export interface BackupAllResult { created: number; unchanged: number; empty: number; failed: { name: string; error: string }[] }
export type AutoBackupResult = GameRef & (BackupResult | { status: 'failed'; error: string } | { status: 'away' });
export interface BackupAccounts { sources: Account[]; targets: Account[]; active: number | null }

export interface RestorePreview {
  createdAt: number;
  files: number;
  registry: number;
  replaces: number;
  currentSavedAt: number;
  backupSavedAt: number;
  steamCloud: boolean;
  /** The game is running, so it may still write over what is restored. */
  playing: boolean;
  ownerInside: boolean;
  /** The backup holds exactly the saves on this PC, so there is nothing to restore. */
  identical: boolean;
  /** When the backup that already holds the current saves was made. null: restoring makes a new one first. */
  currentIn: number | null;
}

export interface DamagedBackup extends GameRef { id: string; createdAt: number }
/** checked counts the backups that could be read, damaged ones included. unreadable ones are not known to be either. */
export interface CheckResult { checked: number; damaged: DamagedBackup[]; unreadable: number }
/** The check that is running, in backups, and the last one that finished. */
export interface CheckState { running: { done: number; total: number } | null; last: (CheckResult & { at: number }) | null }

export interface Stored { games: number; snapshots: number; bytes: number }
/** The counts are about the current location, found is about the chosen one. */
export interface LocationPlan extends Stored { dir: string; from: string; away: Away | null; found: Stored }
export interface LocationResult { dir: string; moved: number; leftovers: boolean }
