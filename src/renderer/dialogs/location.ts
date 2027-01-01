// Changing where backups are kept.
import { errorMessage } from '../../shared/errors.ts';
import type { LocationPlan } from '../../shared/types.ts';
import { dialog, h } from '../dom.ts';
import { plural, size } from '../format.ts';
import { run, saver, toast } from '../state.ts';

export async function changeLocation(): Promise<void> {
  let p: LocationPlan | null;
  try { p = await saver.call('pickLocation'); } catch (e) { toast(errorMessage(e), true); return; }
  if (p) askLocation(p);
}

export function askLocation(p: LocationPlan): void {
  const change = (move: boolean) => {
    dialog.close();
    run('settings', '', async () => {
      const r = await saver.call('changeLocation', p.dir, move);
      toast(r.moved ? `${plural(r.moved, 'backup')} moved to ${r.dir}` : `New backups will go to ${r.dir}`);
      if (r.leftovers) toast(`Some old copies could not be removed from ${p.from}. Your backups are safe in the new location.`, true);
    });
  };
  dialog.replaceChildren(
    h('h2', { id: 'dialog-title' }, 'Change backup location'),
    h('ul', {},
      h('li', {}, 'From ', h('span', { class: 'path' }, p.from)), h('li', {}, 'To ', h('span', { class: 'path' }, p.dir)),
      p.snapshots > 0
        ? h('li', {}, `You have ${plural(p.snapshots, 'backup')} of ${plural(p.games, 'game')} (${size(p.bytes)}). If you move them, the old copies are removed only after every file is checked. If you leave them, they will not show in Game Saver until you change back.`)
        : h('li', {}, 'There are no backups in the current location to move.')),
    h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      p.snapshots > 0 && h('button', { type: 'button', onclick: () => change(false) }, 'Leave them there'),
      h('button', { class: 'primary', type: 'button', onclick: () => change(p.snapshots > 0) }, p.snapshots > 0 ? 'Move backups' : 'Change location')));
  dialog.showModal();
}
