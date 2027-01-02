// When space is worth warning about, which backups may be deleted, and how long the Trash keeps them.
import { latestBackup } from './labels.ts';
import type { BackupInfo, Settings } from './types.ts';

/** One game whose backups take more than this is worth a warning. */
export const GAME_LIMIT_BYTES = 5 * 1024 ** 3;
/** The backup drive is almost full below this share of free space. */
export const DRIVE_LOW_FRACTION = 0.1;
/** Deleted backups stay in the Trash this long. */
export const TRASH_DAYS = 30;
const DAY = 86400000;

type Kept = Pick<BackupInfo, 'reason' | 'pinned'> & { damaged?: boolean };

/** Why a backup cannot be deleted, or null when it can. Expects all of the game's backups, newest first. */
export const keptBecause = <T extends Kept>(backups: T[], b: T): 'latest' | 'pinned' | null => (b === latestBackup(backups) ? 'latest' : b.pinned ? 'pinned' : null);
export const canDelete = (backups: Kept[]) => backups.some((b) => !keptBecause(backups, b));
export const totalSize = (list: { bytes: number }[]) => list.reduce((n, b) => n + b.bytes, 0);

/** The one game to warn about: the biggest that has something to delete and is not hidden. A hidden one returns after growing by the limit again. */
export function gameToWarn<G extends { appid: number; backups: BackupInfo[] }>(games: G[], hidden: Settings['hiddenGameWarnings'] = {}): { game: G; bytes: number } | null {
  let best: { game: G; bytes: number } | null = null;
  for (const game of games) {
    const bytes = totalSize(game.backups), at = hidden[game.appid];
    if (bytes <= GAME_LIMIT_BYTES || !canDelete(game.backups) || (at !== undefined && bytes < at + GAME_LIMIT_BYTES)) continue;
    if (bytes > (best?.bytes ?? 0)) best = { game, bytes };
  }
  return best;
}

export const driveLow = (free: number | null, total: number | null) => free !== null && Boolean(total) && free < (total as number) * DRIVE_LOW_FRACTION;

/** Only when the drive is low, the warning is not hidden, and there is something to delete or to empty. */
export function warnDrive(v: { freeBytes: number | null; totalBytes: number | null; games: { backups: BackupInfo[] }[]; trash: unknown[]; settings: Pick<Settings, 'hiddenDriveWarning'> }): boolean {
  return !v.settings.hiddenDriveWarning && driveLow(v.freeBytes, v.totalBytes) && (v.trash.length > 0 || v.games.some((g) => canDelete(g.backups)));
}

/** A date in the future (the PC's clock was wrong) counts as now. */
export const daysLeft = (deletedAt: number, now = Date.now()) => Math.max(0, Math.ceil((Math.min(deletedAt, now) + TRASH_DAYS * DAY - now) / DAY));
export const expired = (deletedAt: number, now = Date.now()) => now - deletedAt > TRASH_DAYS * DAY;
