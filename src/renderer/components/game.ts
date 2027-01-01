// The parts of a game shown in the list and on its own page.
import type { GameView } from '../../shared/types.ts';
import { addFolder, backup, viewLocation } from '../actions.ts';
import { openRestore } from '../dialogs/restore.ts';
import { h, icon } from '../dom.ts';
import type { Child } from '../dom.ts';
import { ago, date, hasSaves, plural, size, unfinished } from '../format.ts';
import { ui } from '../state.ts';

/** Two steady lines: what state the saves are in, then the facts. */
export function summary(g: GameView, detail = false): Child[] {
  const own = g.backups.find((b) => b.reason !== 'imported');
  const relative = own ? ago(own.createdAt) : '';
  const [state, text] = g.running ? ['running', 'Playing now, backs up when it closes'] : [g.status, {
    ok: () => (own ? `Backed up ${relative === date(own.createdAt) ? '' : relative}`.trim() : 'Same as a shared save'),
    changed: () => 'Changed since last backup',
    never: () => 'Not backed up yet',
    none: () => (g.backups.length ? 'No saves on this PC, backup available' : 'No saves found'),
  }[g.status]()];
  const facts = [
    own && h('time', { datetime: new Date(own.createdAt).toISOString(), title: 'Last backup' }, date(own.createdAt)),
    hasSaves(g) && h('span', {}, detail ? `${size(g.bytes)} in ${plural(g.files, 'file')}` : size(g.bytes)),
    g.backups.length > 0 && h('span', {}, plural(g.backups.length, 'backup')),
  ].filter(Boolean);
  return [h('div', { class: `state ${state}` }, text), facts.length > 0 && h('div', { class: 'facts num' }, facts)];
}

export const uninstalledTag = (g: GameView) => !g.installed && h('span', { class: 'tag' }, 'Uninstalled');

export function art(g: GameView): HTMLElement {
  const box = h('div', { class: 'art', 'aria-hidden': 'true' }, h('span', {}, g.name.split(/\s+/).map((w) => w[0]).filter((c) => /[\p{L}\p{N}]/u.test(c ?? '')).slice(0, 2).join('').toUpperCase()));
  const img = h('img', { src: `art://game/${g.appid}/header`, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.remove());
  box.append(img);
  return box;
}

export const LOCATE_TIP = 'Know where this game keeps its saves? Choose that folder and Game Saver will back it up from now on. Online games often have no save files.';

/** Sits under "No saves found", where other games show their date and size. */
export const locateLink = (g: GameView) => !hasSaves(g) && !g.backups.length && h('button', {
  class: 'link locate', 'data-key': `add-${g.appid}`, 'aria-label': `Locate game save for ${g.name}`, 'aria-description': LOCATE_TIP, 'data-tip': LOCATE_TIP,
  disabled: ui.busy.has(`game-${g.appid}`), onclick: () => addFolder(g),
}, icon('addFolder'), 'Locate game save');

/** In the list every button has its own column, so nothing moves from row to row. */
export function buttons(g: GameView, inPage = false): HTMLElement {
  const p = unfinished(ui.progress);
  const inBatch = ui.busy.has('all') && p !== null && p.action !== 'scan' && p.appid === g.appid;
  const busy = ui.busy.get(`game-${g.appid}`) ?? (inBatch ? 'Backing up' : null);
  const locked = busy !== null;
  const needsBackup = ['never', 'changed'].includes(g.status);
  const restore = g.backups.length > 0 && h('button', { class: 'do-restore outline', 'data-key': `restore-${g.appid}`, 'aria-label': `Restore ${g.name}`, disabled: locked || g.running, title: g.running && 'Close the game first', onclick: () => openRestore(g) }, icon('restore'), 'Restore');
  const save = hasSaves(g) && h('button', { class: `do-backup ${inPage ? 'primary' : needsBackup ? 'wanted' : ''}`, 'data-key': `backup-${g.appid}`, 'aria-label': `Back up ${g.name}`, disabled: locked, onclick: () => backup(g) }, icon('save'), busy || 'Back up');
  const view = !inPage && g.folders.length > 0 && h('button', { class: 'do-view quiet', 'data-key': `view-${g.appid}`, 'aria-label': `View save location of ${g.name}`, title: ['View location', ...g.folders.map((f) => f.path)].join('\n'), onclick: () => viewLocation(g) }, icon('folder'));
  return h('div', { class: inPage ? 'actions' : 'actions columns' }, restore, save, view);
}
