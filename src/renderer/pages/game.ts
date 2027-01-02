import { canDelete, totalSize } from '../../shared/cleanup.ts';
import { backupToRestore, checkedText, needsBackup, newestDamaged, onlyDamagedLeft, problemText, usableFiles } from '../../shared/labels.ts';
import { awayWarning } from '../components/away.ts';
import { addFolder, backup, call, viewBackups } from '../actions.ts';
import { buttons, summary, uninstalledTag, working } from '../components/game.ts';
import { backupTags } from '../components/tag.ts';
import { deleteDamaged, openCleanup } from '../dialogs/cleanup.ts';
import { openRestore } from '../dialogs/restore.ts';
import { openShare } from '../dialogs/share.ts';
import { warning } from '../components/warning.ts';
import { h, icon, spinner } from '../dom.ts';
import type { Children } from '../dom.ts';
import type { GameView } from '../../shared/types.ts';
import { checkingText, date, hasSaves, plural, size } from '../format.ts';
import { listPage } from './list.ts';
import { current, go, run, saver, toast, ui } from '../state.ts';

/** Reads only this game's backups, for after a file was put back. damaged: how many are marked now. */
function checkAgain(g: GameView, damaged: number): HTMLElement {
  const key = `check-${g.appid}`, busy = ui.busy.has(key), p = ui.progress, all = Boolean(current().check?.running);
  const counted = p?.action === 'check' && p.only && p.appid === g.appid && p.total;
  return h('button', { 'data-key': key, disabled: busy || all, title: all ? 'All backups are being checked right now' : 'Reads the backups of this game again', onclick: () => run(key, 'Checking', async () => {
    const result = await saver.call('checkGame', g.appid);
    toast(checkedText(g.name, result, damaged), !result.damaged.length && result.unreadable > 0);
  }) }, busy ? spinner() : icon('rescan'), h('span', { class: 'num' }, busy ? counted ? checkingText(p.done, counted) : 'Checking' : 'Check again'));
}

export function gamePage(): Children {
  const g = current().games.find((x) => x.appid === ui.appid);
  if (!g) { ui.page = 'all'; return listPage(); }
  const locked = ui.busy.has(`game-${g.appid}`) || ui.busy.has('all');
  const hero = h('img', { src: `art://game/${g.appid}/hero`, alt: '' });
  const heroBox = h('div', { class: 'hero' }, hero);
  hero.addEventListener('error', () => heroBox.remove());
  const offer = backupToRestore(g), { away } = current(), older = newestDamaged(g.backups);
  const damaged = g.backups.filter((b) => b.damaged).length;
  return [
    h('button', { class: 'link', 'data-key': 'back', onclick: () => go('all') }, icon('back'), 'All games'),
    awayWarning(),
    offer && warning(older ? `${offer.why === 'gone' ? 'The saves of this game were gone when you last closed it' : 'No saves on this PC'}, and your newest backup is damaged. Your last good backup is older, from ${date(offer.backup.createdAt)}.`
      : offer.why === 'gone' ? 'The saves of this game were gone when you last closed it. If you did not delete them yourself, restore your last backup.'
      : 'No saves on this PC, but you have a backup. Restore it before you play.',
      h('button', { 'data-key': 'missing', disabled: locked, onclick: () => openRestore(g, offer.backup.id) }, icon('restore'), older ? 'Restore last good backup' : 'Restore last backup')),
    (g.failed || older) && needsBackup(g) && warning(g.failed ? `The last backup failed. ${g.failed.replace(/[.\s]*$/, '.')} Your saves are still on this PC.` : 'Your newest backup is damaged. Your saves are still on this PC, so back it up again.',
      h('button', { 'data-key': 'fresh', disabled: locked || working(g.appid) !== null, onclick: () => backup(g) }, icon('save'), 'Back up again')),
    onlyDamagedLeft(g) && warning(`There are no saves on this PC, and ${g.backups.length === 1 ? 'the only backup is damaged' : 'every backup is damaged'}.${g.backups.some((b) => usableFiles(b) !== 0) ? ` Keep ${g.backups.length === 1 ? 'it' : 'them'}: some files inside may still be usable.` : ''}`,
      h('button', { 'data-key': 'usable', onclick: () => viewBackups(g) }, icon('folder'), 'Open folder')),
    heroBox,
    h('div', { class: 'head' },
      h('div', {}, h('div', { class: 'title' }, h('h1', {}, g.name), uninstalledTag(g)), summary(g, true)),
      buttons(g, true)),
    h('section', {},
      h('header', {}, h('h2', {}, 'Save locations', g.bytes > 0 && h('span', { class: 'amount num' }, `${size(g.bytes)} in ${plural(g.files, 'file')}`)), h('button', { 'data-key': 'add', disabled: locked || ui.busy.has(`add-${g.appid}`), onclick: () => addFolder(g) }, icon('addFolder'), hasSaves(g) ? 'Add another folder' : 'Locate game save')),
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
    g.installPath && h('section', {},
      h('header', {}, h('h2', {}, 'Game location')),
      h('ul', { class: 'rows' }, h('li', {},
        h('div', {}, h('div', { class: 'path' }, g.installPath), h('div', { class: 'dim' }, 'Installed by Steam'),
          h('button', { class: 'link below', 'aria-label': `Open the folder ${g.name} is installed in`, 'data-key': 'game-folder', onclick: () => call('openGameFolder', g.appid) }, icon('folder'), 'Open folder'))))),
    h('section', { id: 'backups' },
      h('header', {}, h('h2', {}, 'Backups', g.backups.length > 0 && h('span', { class: 'amount num' }, `${size(totalSize(g.backups))} in ${plural(g.backups.length, 'backup')}`), damaged > 0 && h('span', { class: 'amount num bad' }, `${damaged} damaged`)), h('div', { class: 'actions' },
        (damaged > 0 || ui.busy.has(`check-${g.appid}`)) && checkAgain(g, damaged),
        canDelete(g.backups) && h('button', { class: 'remove', 'data-key': 'delete', disabled: locked || working(g.appid) !== null, onclick: () => openCleanup(g, 'Delete backups') }, icon('trash'), 'Delete backups'))),
      g.backups.length
        ? h('ul', { class: 'rows' }, g.backups.map((b) => h('li', {},
          h('div', { class: 'num' }, h('span', {}, date(b.createdAt)), backupTags(g, b),
            h('div', { class: 'dim' }, `${size(b.bytes)}, ${plural(b.files, 'item')}${b.originalCreatedAt ? `, saved ${date(b.originalCreatedAt)}` : ''}${b.reason === 'pre-restore' ? '. What you had before you restored' : ''}`), b.damaged && h('div', { class: 'why' }, problemText(b))),
          h('div', { class: 'actions' },
            (!b.damaged || b.pinned) && h('button', { class: 'link', 'aria-label': `${b.pinned ? 'Unpin' : 'Pin'} backup from ${date(b.createdAt)}`, title: 'Pinned backups are never removed automatically', 'data-key': `p-${b.id}`, disabled: locked, onclick: () => run(`game-${g.appid}`, 'Updating', () => saver.call('pin', g.appid, b.id, !b.pinned)) }, icon('pin'), b.pinned ? 'Unpin' : 'Pin'),
            h('button', { class: 'link', 'aria-label': `Open backup from ${date(b.createdAt)}`, 'data-key': `o-${b.id}`, onclick: () => call('openBackup', g.appid, b.id) }, icon('folder'), 'Open folder'),
            !b.damaged && h('button', { class: 'link', 'aria-label': `Share backup from ${date(b.createdAt)}`, 'data-key': `s-${b.id}`, disabled: locked || ui.busy.has(`share-${g.appid}`), onclick: () => openShare(g, b) }, icon('share'), 'Share'),
            b.damaged ? h('button', { class: 'remove', 'aria-label': `Delete damaged backup from ${date(b.createdAt)}`, 'data-key': `d-${b.id}`, disabled: locked || b.pinned, title: b.pinned && 'Unpin it first to delete it', onclick: () => deleteDamaged(g, b) }, icon('trash'), 'Delete')
              : h('button', { 'aria-label': `Restore backup from ${date(b.createdAt)}`, 'data-key': `r-${b.id}`, disabled: locked, onclick: () => openRestore(g, b.id) }, icon('restore'), 'Restore')))))
        : h('p', { class: 'dim' }, away ? "Your backups can't be reached right now." : hasSaves(g) ? 'No backups yet. Click Back up to create the first one.' : 'No backups yet.')),
  ];
}
