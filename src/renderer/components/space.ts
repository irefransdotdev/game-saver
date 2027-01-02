// Warnings about the room backups take. Shown in the window only, never from the tray.
import { gameToWarn, warnDrive } from '../../shared/cleanup.ts';
import { openCleanup, openDrive } from '../dialogs/cleanup.ts';
import { h } from '../dom.ts';
import { size } from '../format.ts';
import { current, run, saver } from '../state.ts';
import { warning } from './warning.ts';

const hide = (target: number | 'drive', key: string) => h('button', { class: 'quiet', 'data-key': key, onclick: () => run(key, '', () => saver.call('hideWarning', target)) }, 'Hide');
export const driveName = (backupDir: string) => backupDir.slice(0, 2).toUpperCase();

export function spaceWarnings(): HTMLElement[] {
  const v = current(), out: HTMLElement[] = [];
  if (warnDrive({ ...v, trash: v.trash ?? [] })) {
    out.push(warning(`Drive ${driveName(v.settings.backupDir)} is almost full. ${size(v.freeBytes ?? 0)} of ${size(v.totalBytes ?? 0)} is free.`,
      hide('drive', 'hide-drive'), h('button', { 'data-key': 'space-drive', onclick: openDrive }, 'Free up space')));
  }
  const big = gameToWarn(v.games, v.settings.hiddenGameWarnings);
  if (big) {
    out.push(warning(`Backups for ${big.game.name} use ${size(big.bytes)}.`,
      hide(big.game.appid, 'hide-game'), h('button', { 'data-key': 'space-game', onclick: () => openCleanup(big.game) }, 'Free up space')));
  }
  return out;
}
