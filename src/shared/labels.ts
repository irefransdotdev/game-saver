// Words the window and the tray menu both use.
import type { GameStatus } from './types.ts';

type HasStatus = Pick<GameStatus, 'status'>;
export const needsBackup = (g: HasStatus) => g.status === 'never' || g.status === 'changed';

/** What backing up everything would do now. With a count of 0 there is nothing to click for. */
export function backupAllLabel(games: HasStatus[]): { count: number; text: string } {
  const count = games.filter(needsBackup).length;
  if (count) return { count, text: `Back up ${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}` };
  return { count, text: games.some((g) => g.status === 'ok') ? 'Saves up to date' : 'No saves to back up' };
}
