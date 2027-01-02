// Words the window and the tray menu both use.
import { listNames } from './catch-up.ts';
import type { BackupInfo, CheckResult, Corner, GameStatus, GameView, Problem } from './types.ts';

type HasStatus = Pick<GameStatus, 'status'>;
export const needsBackup = (g: HasStatus) => g.status === 'never' || g.status === 'changed';

type Kind = Pick<BackupInfo, 'reason'> & { damaged?: boolean };
const isOwn = (b: Kind) => b.reason !== 'imported';

/** The newest one made here. What was kept before a restore is only that when there is nothing else. */
const newestOwn = <T extends Kind>(backups: T[]): T | undefined => backups.find((b) => isOwn(b) && b.reason !== 'pre-restore') ?? backups.find(isOwn);

/** The newest backup, or when that one is damaged, the newest good one. Never someone else's. Expects the newest first. */
export const latestBackup = <T extends Kind>(backups: T[]): T | undefined => {
  const newest = newestOwn(backups);
  return newest?.damaged ? backups.find((b) => isOwn(b) && !b.damaged) : newest;
};

/** True when the newest backup no longer holds what was saved, and nothing good was kept after it. */
export const newestDamaged = (backups: Kind[]): boolean => {
  const newest = newestOwn(backups);
  return newest?.damaged === true && !backups.slice(0, backups.indexOf(newest)).some((b) => isOwn(b) && !b.damaged);
};

/** "latest" is always the newest one made here, damaged or not. The good one before a damaged newest is the "last good". */
export const recency = (backups: BackupInfo[], b: BackupInfo): 'latest' | 'last good' | null => (b === newestOwn(backups) ? 'latest' : b === latestBackup(backups) ? 'last good' : null);

/** The damaged newest backup that this older one would be restored instead of. */
export function newerDamaged(backups: BackupInfo[], b: BackupInfo): BackupInfo | null {
  const newest = newestOwn(backups);
  return newest?.damaged && b.reason !== 'imported' && b.createdAt < newest.createdAt ? newest : null;
}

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

const howMany = (p: Problem) => p.missing + p.incomplete + p.changed;

/** e.g. "1 of 7 files is missing: config.cfg" */
export function problemText({ problem: p, files }: Pick<BackupInfo, 'problem' | 'files'>): string {
  if (!p) return 'Some files no longer match';
  const n = howMany(p), one = n === 1;
  const kinds = [p.missing && 'missing', p.incomplete && 'incomplete', p.changed && 'changed'].filter((k) => typeof k === 'string');
  const what = kinds.length > 1 ? `${one ? 'is' : 'are'} ${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1)}` : kinds[0] === 'changed' ? `${one ? 'has' : 'have'} changed` : `${one ? 'is' : 'are'} ${kinds[0]}`;
  return `${files === 1 ? 'Its only file' : `${n.toLocaleString()} of ${files.toLocaleString()} files`} ${what}: ${listNames(p.names, n)}`;
}

/** What checking one game's backups again found. before: how many were marked as damaged. */
export function checkedText(name: string, { checked, damaged, unreadable }: CheckResult, before: number): string {
  const some = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'backup' : 'backups'} of ${name}`;
  const bad = damaged.length;
  if (bad) return `${some(bad)} ${bad === 1 ? 'is' : 'are'} ${bad > before ? '' : 'still '}damaged`;
  if (unreadable) return `${some(unreadable)} could not be checked`;
  return checked === 1 ? `The backup of ${name} is fine` : `All ${some(checked)} are fine`;
}

/** How many files of a damaged backup have nothing known to be wrong, or null when that was not recorded. */
export const usableFiles = ({ problem, files }: Pick<BackupInfo, 'problem' | 'files'>): number | null => (problem ? files - howMany(problem) : null);

/** No saves on this PC and no good backup: the damaged ones may be all that is left. */
export const onlyDamagedLeft = (g: Pick<GameView, 'status' | 'backups'>): boolean => g.status === 'none' && g.backups.length > 0 && g.backups.every((b) => b.damaged);

/** What backing up everything would do now. With a count of 0 there is nothing to click for. */
export function backupAllLabel(games: HasStatus[]): { count: number; text: string } {
  const count = games.filter(needsBackup).length;
  if (count) return { count, text: `Back up ${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}` };
  if (games.some((g) => g.status === 'away')) return { count, text: 'Back up games' };
  return { count, text: games.some((g) => g.status === 'ok') ? 'Saves up to date' : 'No saves to back up' };
}

/** Where the cards about a closed game can be. The first one is the default. */
export const CORNERS: [Corner, string][] = [['top-right', 'Top right'], ['top-left', 'Top left'], ['bottom-right', 'Bottom right'], ['bottom-left', 'Bottom left']];
