// What notifications say about several games at once.
import type { DamagedBackup } from './types.ts';

/** total: how many there are, when names holds only the first few. "A", "A and B", "A, B and C", then "A, B, C and 2 more". Notifications have little room. */
export function listNames(names: string[], total = names.length): string {
  const shown = total > 3 ? [...names.slice(0, 3), `${(total - 3).toLocaleString()} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? '';
}

/** damaged: the ones backed up because their newest backup was damaged. back: the backups could not be reached for a while, instead of Game Saver being closed. */
export function catchUpNotice(names: string[], damaged: string[] = [], back = false): { title: string; text: string } {
  const one = names.length === 1;
  if (damaged.length === names.length) {
    return { title: 'Backed up again', text: `The newest ${one ? 'backup' : 'backups'} of ${listNames(names)} ${one ? 'was' : 'were'} damaged. ${one ? 'Its' : 'Their'} saves are backed up again.` };
  }
  return {
    title: `Caught up on ${names.length.toLocaleString()} ${one ? 'game' : 'games'}`,
    text: `${listNames(names)} changed${damaged.length ? ' or had a damaged backup' : ` while ${back ? "your backups couldn't be reached" : 'Game Saver was closed'}`}. ${one ? 'Its' : 'Their'} saves are backed up now.`,
  };
}

/** When the newest backup is damaged but the saves are still there. */
export const againNotice = (name: string): { title: string; text: string } => ({ title: 'Your newest backup is damaged', text: `${name} still has its saves on this PC. Click to back it up again.` });

/** page: where a click leads, when it is about one game. */
export function damagedNotice(found: DamagedBackup[]): { title: string; text: string; page?: string } {
  const games = [...new Map(found.map((b) => [b.appid, b.name]))], n = found.length;
  return {
    title: n === 1 ? 'A backup is damaged' : `${n.toLocaleString()} backups are damaged`,
    text: `Files are missing or incomplete in ${n === 1 ? 'a backup' : 'backups'} of ${listNames(games.map(([, name]) => name))}. Click to see ${n === 1 ? 'it' : 'them'}.`,
    page: games.length === 1 ? `game-${games[0][0]}` : undefined,
  };
}
