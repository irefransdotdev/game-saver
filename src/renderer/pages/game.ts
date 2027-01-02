import { totalSize } from '../../shared/cleanup.ts';
import { backupToRestore, latestBackup, needsBackup } from '../../shared/labels.ts';
import { awayWarning } from '../components/away.ts';
import { addFolder, backup, call } from '../actions.ts';
import { buttons, newestDamaged, summary, uninstalledTag, working } from '../components/game.ts';
import { openRestore } from '../dialogs/restore.ts';
import { openShare } from '../dialogs/share.ts';
import { warning } from '../components/warning.ts';
import { h, icon } from '../dom.ts';
import type { Children } from '../dom.ts';
import { REASONS, date, hasSaves, plural, size } from '../format.ts';
import { listPage } from './list.ts';
import { current, go, run, saver, ui } from '../state.ts';

export function gamePage(): Children {
  const g = current().games.find((x) => x.appid === ui.appid);
  if (!g) { ui.page = 'all'; return listPage(); }
  const locked = ui.busy.has(`game-${g.appid}`) || ui.busy.has('all');
  const hero = h('img', { src: `art://game/${g.appid}/hero`, alt: '' });
  const heroBox = h('div', { class: 'hero' }, hero);
  hero.addEventListener('error', () => heroBox.remove());
  const offer = backupToRestore(g), { away } = current();
  return [
    h('button', { class: 'link', 'data-key': 'back', onclick: () => go('all') }, icon('back'), 'All games'),
    awayWarning(),
    offer && warning(offer.why === 'gone' ? 'The saves of this game were gone when you last closed it. If you did not delete them yourself, restore your last backup.'
      : 'No saves on this PC, but you have a backup. Restore it before you play.',
      h('button', { 'data-key': 'missing', disabled: locked || g.running, onclick: () => openRestore(g, offer.backup.id) }, icon('restore'), 'Restore last backup')),
    newestDamaged(g) && needsBackup(g) && warning('Your newest backup is damaged. Your saves are still on this PC, so make a fresh backup now.',
      h('button', { 'data-key': 'fresh', disabled: locked || working(g.appid) !== null, onclick: () => backup(g) }, icon('save'), 'Back up now')),
    heroBox,
    h('div', { class: 'head' },
      h('div', {}, h('div', { class: 'title' }, h('h1', {}, g.name), uninstalledTag(g)), summary(g, true)),
      buttons(g, true)),
    h('section', {},
      h('header', {}, h('h2', {}, 'Save locations', g.bytes > 0 && h('span', { class: 'amount num' }, `${size(g.bytes)} in ${plural(g.files, 'file')}`)), h('button', { 'data-key': 'add', disabled: locked, onclick: () => addFolder(g) }, icon('addFolder'), hasSaves(g) ? 'Add another folder' : 'Locate game save')),
      g.folders.length || g.registry
        ? h('ul', { class: 'rows' },
          g.folders.map((f, i) => h('li', {},
            h('div', {}, h('div', { class: 'path' }, f.path), h('div', { class: 'dim' }, `Found by: ${f.sources.join(', ')}`)),
            h('button', { class: 'link', 'aria-label': `Open ${f.path}`, 'data-key': `loc-${i}`, onclick: () => call('openSaveFolder', g.appid, i) }, icon('folder'), 'Open folder'))),
          g.registry > 0 && h('li', {}, h('div', {}, `${plural(g.registry, 'save entry', 'save entries')} in the Windows registry`)))
        : h('p', { class: 'dim' }, 'No saves found yet. Play it once and rescan, or locate the folder yourself.'),
      g.customFolders.length > 0 && h('ul', { class: 'rows' }, g.customFolders.map((f) => h('li', {},
        h('div', {}, h('div', { class: 'path' }, f), h('div', { class: 'dim' }, 'Added by you')),
        h('button', { class: 'link', 'aria-label': `Stop using ${f}`, 'data-key': `rm-${f}`, disabled: locked, onclick: () => run(`game-${g.appid}`, 'Updating', () => saver.call('removeFolder', g.appid, f)) }, 'Stop using'))))),
    h('section', { id: 'backups' },
      h('header', {}, h('h2', {}, 'Backups', g.backups.length > 0 && h('span', { class: 'amount num' }, `${size(totalSize(g.backups))} in ${plural(g.backups.length, 'backup')}`))),
      g.backups.length
        ? h('ul', { class: 'rows' }, g.backups.map((b) => h('li', {},
          h('div', { class: 'num' }, h('span', {}, date(b.createdAt)), b === latestBackup(g.backups) && h('span', { class: 'tag latest' }, 'Latest'), REASONS[b.reason] && h('span', { class: 'tag' }, REASONS[b.reason]), b.pinned && h('span', { class: 'tag' }, 'Pinned'), b.damaged && h('span', { class: 'tag bad' }, 'Damaged'),
            h('div', { class: 'dim' }, `${size(b.bytes)}, ${plural(b.files, 'item')}${b.originalCreatedAt ? `, saved ${date(b.originalCreatedAt)}` : ''}${b.damaged ? ". Some files no longer match, so it can't be restored" : ''}`)),
          h('div', { class: 'actions' },
            h('button', { class: 'link', 'aria-label': `${b.pinned ? 'Unpin' : 'Pin'} backup from ${date(b.createdAt)}`, title: 'Pinned backups are never removed automatically', 'data-key': `p-${b.id}`, disabled: locked || (b.damaged && !b.pinned), onclick: () => run(`game-${g.appid}`, 'Updating', () => saver.call('pin', g.appid, b.id, !b.pinned)) }, icon('pin'), b.pinned ? 'Unpin' : 'Pin'),
            h('button', { class: 'link', 'aria-label': `Open backup from ${date(b.createdAt)}`, 'data-key': `o-${b.id}`, onclick: () => call('openBackup', g.appid, b.id) }, icon('folder'), 'Open folder'),
            h('button', { class: 'link', 'aria-label': `Share backup from ${date(b.createdAt)}`, 'data-key': `s-${b.id}`, disabled: locked || b.damaged, onclick: () => openShare(g, b) }, icon('share'), 'Share'),
            h('button', { 'aria-label': `Restore backup from ${date(b.createdAt)}`, 'data-key': `r-${b.id}`, disabled: locked || g.running || b.damaged, title: b.damaged && 'This backup is damaged', onclick: () => openRestore(g, b.id) }, icon('restore'), 'Restore')))))
        : h('p', { class: 'dim' }, away ? "Your backups can't be reached right now." : hasSaves(g) ? 'No backups yet. Click Back up to create the first one.' : 'No backups yet.')),
  ];
}
