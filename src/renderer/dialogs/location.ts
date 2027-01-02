// Changing where backups are kept.
import { errorMessage } from '../../shared/errors.ts';
import type { LocationPlan } from '../../shared/types.ts';
import { dialog, h } from '../dom.ts';
import type { Child } from '../dom.ts';
import { plural, size } from '../format.ts';
import { current, run, saver, toast } from '../state.ts';

export async function changeLocation(): Promise<void> {
  let p: LocationPlan | null;
  try { p = await saver.call('pickLocation'); } catch (e) { toast(errorMessage(e), true); return; }
  if (p) askLocation(p);
}

/** The backups cannot be reached, so there is nothing to move: either they are in the chosen folder, or it is a fresh start. */
function askAway(p: LocationPlan): void {
  const found = p.found.snapshots, path = (dir: string) => h('span', { class: 'path' }, dir);
  const use = () => {
    dialog.close();
    run('settings', '', async () => { await saver.call('changeLocation', p.dir, false); toast(found ? `Now using ${p.dir}` : `New backups will go to ${p.dir}`); });
  };
  const button = (label: string, onclick: () => void, kind = '') => h('button', { class: kind, type: 'button', onclick }, label);
  const cancel = button('Cancel', () => dialog.close()), again = button('Choose another', () => { dialog.close(); changeLocation(); });
  const drive = p.from.slice(0, 2).toUpperCase();
  const [title, facts, note, ...actions] = found
    ? ['Use this folder?', [path(p.dir), `It has ${plural(found, 'backup')} of ${plural(p.found.games, 'game')}, ${size(p.found.bytes)} in total.`],
      h('p', { class: 'dim' }, 'Game Saver will use them from now on. Nothing is moved or copied.'), cancel, button('Use this folder', use, 'primary')] as const
    : p.away === 'folder'
      ? ['Start over in this folder?', [path(p.dir), 'There are no backups in it.'],
        h('p', { class: 'caution' }, "Your old backups won't show in Game Saver unless you choose their folder again."), cancel, again, button('Start over here', use, 'primary')] as const
      : ['Use another location?', [['From ', path(p.from)], ['To ', path(p.dir)]],
        h('p', { class: 'caution' }, `Your backups on ${drive} can't be moved while it is not connected. They stay there, and won't show in Game Saver unless you change back.`), cancel, button('Use this location', use, 'primary')] as const;
  dialog.replaceChildren(h('h2', { id: 'dialog-title' }, title), h('ul', {}, facts.map((f) => h('li', {}, ...(Array.isArray(f) ? f as Child[] : [f as Child])))), note, h('div', { class: 'actions' }, actions));
  dialog.showModal();
}

export function askLocation(p: LocationPlan): void {
  if (p.away) { askAway(p); return; }
  const change = (move: boolean) => {
    dialog.close();
    run('settings', '', async () => {
      const r = await saver.call('changeLocation', p.dir, move);
      toast(r.moved ? `${plural(r.moved, 'backup')} moved to ${r.dir}` : `New backups will go to ${r.dir}`);
      if (r.leftovers) toast(`Some old copies could not be removed from ${p.from}. Your backups are safe in the new location.`, true);
    });
  };
  const trashed = (current().trash ?? []).length; // the Trash moves along
  const movable = p.snapshots > 0 || trashed > 0;
  dialog.replaceChildren(
    h('h2', { id: 'dialog-title' }, 'Change backup location'),
    h('ul', {},
      h('li', {}, 'From ', h('span', { class: 'path' }, p.from)), h('li', {}, 'To ', h('span', { class: 'path' }, p.dir)),
      p.snapshots > 0
        ? h('li', {}, `You have ${plural(p.snapshots, 'backup')} of ${plural(p.games, 'game')}, ${size(p.bytes)} in total. If you move them, the old copies are removed only after every file is checked. If you leave them, they will not show in Game Saver until you change back.`)
        : !trashed && h('li', {}, 'There are no backups in the current location to move.'),
      trashed > 0 && h('li', {}, `The Trash holds ${plural(trashed, 'backup')}. They move along with your backups, or stay if you leave them there.`)),
    h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      movable && h('button', { type: 'button', onclick: () => change(false) }, 'Leave them there'),
      h('button', { class: 'primary', type: 'button', onclick: () => change(movable) }, movable ? 'Move backups' : 'Change location')));
  dialog.showModal();
}
