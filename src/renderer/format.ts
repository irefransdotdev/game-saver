// Words, numbers and dates as people read them.
import type { Account, GameView, Progress, Reason, ScanStep, UpdateState } from '../shared/types.ts';
import { ui } from './state.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function size(bytes: number): string {
  if (bytes < 1024) return plural(bytes, 'byte');
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024, i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}
export const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const date = (ms: number) => dateFormat.format(ms);

export function ago(ms: number): string {
  const min = Math.floor((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${plural(Math.floor(min / 60), 'hour')} ago`;
  if (min < 43200) return `${plural(Math.floor(min / 1440), 'day')} ago`;
  return date(ms);
}
export const REASONS: Partial<Record<Reason, string>> = { auto: 'Automatic', 'pre-restore': 'Previous', imported: 'Shared with you' };
export const hasSaves = (g: GameView) => g.status !== 'none';
export const person = (a: Account) => (a.name ? `${a.name} (${a.id})` : `Account ${a.id}`);
export const unfinished = (p: Progress | null | undefined): Progress | null => (p && p.done !== p.total ? p : null);
export const SCAN_STEPS: Record<ScanStep, string> = {
  library: 'Reading your Steam library', check: 'Checking for a newer save list', download: 'Downloading the save list',
  prepare: 'Preparing the save list', games: 'Looking for your saves', end: '',
};

export function updateText(u: UpdateState): string {
  if (u.status === 'available') return `Version ${u.version} is available. Game Saver restarts to finish updating.`;
  if (u.status === 'downloading') return `Downloading version ${u.version}, ${u.percent}%`;
  if (u.status === 'installing') return `Installing version ${u.version}. Game Saver will restart.`;
  if (u.status === 'off') return 'Updates work in the installed app only.';
  return u.checkedAt ? `${u.status === 'latest' ? 'You have the newest version. ' : ''}Last checked ${ago(u.checkedAt)}.` : 'Not checked for updates yet.';
}

export function progressText(p: Progress): string {
  if (p.action === 'scan' && ui.view?.ready && ui.view.refreshing) return 'Checking for changes';
  if (p.action === 'scan') return p.total ? `${SCAN_STEPS[p.step]}, ${p.done + 1} of ${p.total}` : SCAN_STEPS[p.step];
  const verb = { backup: 'Backing up', restore: 'Restoring', move: 'Moving', check: 'Checking the backups of', find: 'Looking for the saves of' }[p.action];
  const onButton = ui.page !== 'settings' && ui.page !== 'game' && ui.page !== 'trash'; // the list shows the count on its main button
  return p.count && !onButton ? `${batchText(p)}: ${p.name}` : `${verb} ${p.name}`;
}

export const checkingText = (done: number, total: number) => `Checking ${Math.min(done + 1, total)} of ${total}`;

/** How far backing up every game is. null while no game has started. */
export const batchText = (p: Progress | null) => (p && p.action !== 'scan' && p.count ? `Backing up ${(p.index ?? 0) + 1} of ${p.count}` : null);
