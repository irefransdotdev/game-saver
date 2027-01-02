// The parts of a game shown in the list and on its own page.
import { backupToRestore, latestBackup, needsBackup, newestDamaged, onlyDamagedLeft } from '../../shared/labels.ts';
import { totalSize } from '../../shared/cleanup.ts';
import type { GameView } from '../../shared/types.ts';
import { addFolder, backup, play, viewBackups, viewLocation } from '../actions.ts';
import { AWAY, offWhileAway } from './away.ts';
import { openRestore } from '../dialogs/restore.ts';
import { h, icon, spinner, startedAgo } from '../dom.ts';
import type { Child } from '../dom.ts';
import { ago, date, hasSaves, plural, size, unfinished } from '../format.ts';
import { current, finishedAgo, go, ui } from '../state.ts';

/** Two steady lines: what state the saves are in and when they were last backed up, then the backups and the saves. Every size stands next to what it measures. inPage: the sections below show the sizes. */
export function summary(g: GameView, inPage = false): Child[] {
  const own = latestBackup(g.backups);
  const active = g.status === 'ok' ? g.backups.find((b) => b.id === g.active) : undefined, shown = own && (active ?? own);
  const older = newestDamaged(g.backups);
  const relative = shown ? ago(shown.createdAt) : '';
  const damaged = g.backups.filter((b) => b.damaged).length;
  const [state, text] = g.running ? ['running', g.status === 'away' ? 'Playing now' : 'Playing now, backs up when it closes'] : [g.status, {
    ok: () => (own && active && active.createdAt < own.createdAt ? 'Using an older backup' : shown ? `Backed up ${relative === date(shown.createdAt) ? '' : relative}`.trim() : 'Same as a shared save'),
    changed: () => (g.failed ? 'Backup failed' : newestDamaged(g.backups) ? 'Newest backup is damaged' : 'Changed since last backup'),
    never: () => (g.failed ? 'Backup failed' : 'Not backed up yet'),
    away: () => AWAY,
    none: () => (current().away || onlyDamagedLeft(g) ? 'No saves on this PC' : g.backups.some((b) => !b.damaged) ? 'No saves on this PC, backup available' : 'No saves found'),
  }[g.status]()];
  const count = plural(g.backups.length, 'backup');
  const links = inPage ? [] : [
    g.backups.length > 0 && h('span', {}, h('button', { class: 'link soft', 'data-key': `backups-${g.appid}`, 'aria-label': `Open the folder with ${count} of ${g.name}`, onclick: () => viewBackups(g) }, count), ` (${size(totalSize(g.backups))})`),
    damaged > 0 && h('span', {}, h('button', { class: 'link soft bad', 'data-key': `damaged-${g.appid}`, 'aria-label': `View ${plural(damaged, 'damaged backup')} of ${g.name}`, onclick: () => { go('game', g.appid); document.getElementById('backups')?.scrollIntoView(); } }, `${damaged} damaged`)),
    g.folders.length > 0 && h('span', {}, h('button', { class: 'link soft', 'data-key': `view-${g.appid}`, 'aria-label': `Open save folder of ${g.name}`, title: g.folders.map((f) => f.path).join('\n'), onclick: () => viewLocation(g) }, 'Open save folder'), g.bytes > 0 && ` (${size(g.bytes)})`),
  ].filter(Boolean);
  return [
    h('div', { class: 'facts num' }, h('span', { class: `state ${backupToRestore(g) || onlyDamagedLeft(g) ? 'missing' : state}` }, text),
      shown && h('time', { datetime: new Date(shown.createdAt).toISOString(), title: older ? 'Last good backup' : shown === own ? 'Last backup' : 'Active backup' }, `${older ? 'Last good: ' : ''}${date(shown.createdAt)}`)),
    links.length > 0 && h('div', { class: 'facts num' }, links)];
}

export const uninstalledTag = (g: GameView) => !g.installed && h('span', { class: 'tag' }, 'Uninstalled');

/** Being backed up or restored. */
const isLocked = (g: GameView) => ui.busy.has(`game-${g.appid}`) || working(g.appid) !== null;

/** The game's picture. Resting the mouse on its row shows Play there. */
export function art(g: GameView): HTMLElement {
  const box = h('div', { class: 'art' }, h('span', { 'aria-hidden': 'true' }, g.name.split(/\s+/).map((w) => w[0]).filter((c) => /[\p{L}\p{N}]/u.test(c ?? '')).slice(0, 2).join('').toUpperCase()));
  const img = h('img', { src: `art://game/${g.appid}/header`, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.remove());
  box.append(img);
  const starting = ui.busy.has(`play-${g.appid}`);
  if (g.installed && !g.running) box.append(h('button', { class: `cover-play${starting ? ' starting' : ''}`, 'data-key': `play-${g.appid}`, 'aria-label': `Play ${g.name}`, title: starting ? 'Starting' : 'Play', disabled: starting || isLocked(g), onclick: () => play(g) }, h('span', {}, starting ? spinner() : icon('play'))));
  return box;
}

export const LOCATE_TIP = 'Know where this game keeps its saves? Choose that folder and Game Saver will back it up from now on. Online games often have no save files.';

/** Sits under "No saves found", where other games show their date and size. */
export const locateLink = (g: GameView) => !hasSaves(g) && !g.backups.length && h('button', {
  class: 'link locate', 'data-key': `add-${g.appid}`, 'aria-label': `Locate game save for ${g.name}`, 'aria-description': LOCATE_TIP, 'data-tip': LOCATE_TIP,
  disabled: ui.busy.has(`game-${g.appid}`), onclick: () => addFolder(g),
}, icon('addFolder'), 'Locate game save');

/** How far the backup or restore of this game is, from 0 to 1. null when there is none. */
export function working(appid: number): number | null {
  const p = unfinished(ui.progress);
  if (!p || p.action === 'scan' || p.action === 'move' || p.action === 'check' || p.action === 'find' || p.appid !== appid) return null;
  return p.total ? Math.min(1, p.count ? p.done - (p.index ?? 0) : p.done / p.total) : 0;
}

/** In the list every button has its own column. A Restore that is alone takes the place of Back up, so no gap is left. */
export function buttons(g: GameView, inPage = false): HTMLElement {
  const busy = ui.busy.get(`game-${g.appid}`) ?? (working(g.appid) === null ? null : ui.progress?.action === 'restore' ? 'Restoring' : 'Backing up');
  const locked = busy !== null;
  const done = locked ? null : finishedAgo(g.appid);
  const allDamaged = g.backups.every((b) => b.damaged);
  const restore = g.backups.length > 0 && h('button', { class: `do-restore ${!inPage && backupToRestore(g) ? 'rescue' : 'outline'}`, 'data-key': `restore-${g.appid}`, 'aria-label': `Restore ${g.name}`, disabled: locked || allDamaged, title: allDamaged && 'Every backup of this game is damaged', onclick: () => openRestore(g) }, icon('restore'), 'Restore');
  const save = hasSaves(g) && h('button', { class: `do-backup ${inPage ? 'primary' : needsBackup(g) ? 'wanted' : ''} ${done !== null ? 'done' : ''}`, 'data-key': `backup-${g.appid}`, 'aria-label': `Back up ${g.name}`, ...offWhileAway(locked || done !== null), onclick: () => backup(g) }, locked ? spinner() : done !== null ? startedAgo(icon('ok'), done) : icon('save'), busy ?? (done !== null ? 'Done' : 'Back up'));
  const starting = ui.busy.get(`play-${g.appid}`);
  const start = inPage && g.installed && h('button', { class: 'do-play', 'data-key': `play-${g.appid}`, 'aria-label': `Play ${g.name}`, disabled: locked || g.running || Boolean(starting), onclick: () => play(g) }, starting && !g.running ? spinner() : icon('play'), g.running ? 'Playing' : starting ?? 'Play');
  return h('div', { class: inPage ? 'actions' : 'actions columns' }, restore, save, start);
}
