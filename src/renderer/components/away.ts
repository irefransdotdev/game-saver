// What to say and offer while the backups cannot be reached.
import { changeLocation } from '../dialogs/location.ts';
import { h, icon } from '../dom.ts';
import { current, run, saver, toast, ui } from '../state.ts';
import { driveName } from './space.ts';
import { warning } from './warning.ts';

export const AWAY = "Can't check backups right now";

/** A button's state while the backups cannot be reached, with the reason as its tooltip. */
export const offWhileAway = (disabled = false) => ({ disabled: disabled || Boolean(current().away), title: current().away ? "Your backups can't be reached" : null });

/** inSettings: Change location is already on the page. */
export function awayWarning(inSettings = false): HTMLElement | null {
  const { away, settings: { backupDir } } = current();
  if (!away) return null;
  const drive = `Drive ${driveName(backupDir)}`, busy = ui.busy.has('find');
  const again = h('button', { class: away === 'folder' && 'quiet', 'data-key': 'find', disabled: busy, onclick: () => run('find', 'Looking', async () => {
    if (!await saver.call('findBackups')) toast(away === 'drive' ? `${drive} is still not connected` : `Still missing: ${backupDir}`, true);
  }) }, icon('rescan'), 'Try again');
  const choose = (label: string, quiet: boolean) => h('button', { class: quiet && 'quiet', 'data-key': 'find-dir', disabled: ui.busy.has('settings'), onclick: changeLocation }, !quiet && icon('folder'), label);
  return away === 'drive'
    ? warning(`${drive} is not connected, so your backups can't be reached. Connect it, then try again.`, ...(inSettings ? [] : [choose('Change location', true)]), again)
    : warning(`Your backup folder ${backupDir} is missing. If you moved it, choose where it is now.`, again, choose('Choose folder', false));
}
