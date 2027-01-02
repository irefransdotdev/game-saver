// Words the window and the tray menu both use.
import type { BackupInfo, GameStatus, GameView } from './types.ts';

type HasStatus = Pick<GameStatus, 'status'>;
export const needsBackup = (g: HasStatus) => g.status === 'never' || g.status === 'changed';

/** The newest backup that is not damaged and did not come from someone else. Expects the newest first. */
export const latestBackup = <T extends Pick<BackupInfo, 'reason'> & { damaged?: boolean }>(backups: T[]): T | undefined => backups.find((b) => !b.damaged && b.reason !== 'imported');

/**
 * The backup to offer when a game has no saves on this PC, and why: they were gone when it closed, or it is installed
 * and ready to play without them. Uninstalled games normally have no saves, so they get no offer.
 */
export function backupToRestore(g: Pick<GameView, 'status' | 'missing' | 'installed' | 'running' | 'backups'>): { backup: BackupInfo; why: 'gone' | 'empty' } | null {
  const backup = g.status === 'none' ? latestBackup(g.backups) : undefined;
  if (!backup) return null;
  if (g.missing) return { backup, why: 'gone' };
  return g.installed && !g.running ? { backup, why: 'empty' } : null;
}

/** What backing up everything would do now. With a count of 0 there is nothing to click for. */
export function backupAllLabel(games: HasStatus[]): { count: number; text: string } {
  const count = games.filter(needsBackup).length;
  if (count) return { count, text: `Back up ${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}` };
  if (games.some((g) => g.status === 'away')) return { count, text: 'Back up games' };
  return { count, text: games.some((g) => g.status === 'ok') ? 'Saves up to date' : 'No saves to back up' };
}
