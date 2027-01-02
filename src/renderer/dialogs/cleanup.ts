// Making room: choosing backups to delete, and emptying the Trash. Deleted backups wait in the Trash.
import { TRASH_DAYS, canDelete, keptBecause, totalSize } from '../../shared/cleanup.ts';
import { latestBackup, newestDamaged, onlyDamagedLeft, usableFiles } from '../../shared/labels.ts';
import type { BackupInfo, GameView, TrashItem } from '../../shared/types.ts';
import { recencyTag } from '../components/tag.ts';
import { driveName } from '../components/space.ts';
import { dialog, h, inputOf } from '../dom.ts';
import { REASONS, date, plural, size } from '../format.ts';
import { current, go, run, saver, toast } from '../state.ts';
import { openInUse } from './in-use.ts';

const title = (text: string) => h('h2', { id: 'dialog-title' }, text);
const cancel = (text = 'Cancel') => h('button', { type: 'button', onclick: () => dialog.close() }, text);
const show = () => { if (!dialog.open) dialog.showModal(); };

const KEPT = { latest: 'Your latest backup is always kept', good: 'Your last good backup is always kept', pinned: 'Pinned. Unpin it first to delete it' };

/** Moves them to the Trash. The ones that are open in another program are offered again. */
function removeAll(g: GameView, list: BackupInfo[], done: (deleted: number) => void): void {
  let left: BackupInfo[] = [];
  void run(`game-${g.appid}`, 'Deleting', async () => {
    const r = await saver.call('deleteBackups', g.appid, list.map((b) => b.id));
    if (r.deleted) done(r.deleted);
    left = list.filter((b) => r.inUse.includes(b.id));
  }).then(() => { if (left.length) openInUse(g.name, left, 'delete', () => removeAll(g, left, done)); });
}

/** Takes a backup out of the Trash. */
export function recover(key: string, b: TrashItem, done: (r: { name: string; pinned: boolean }) => void = () => {}): void {
  let inUse = false;
  void run(key, 'Recovering', async () => {
    const r = await saver.call('recoverBackup', b.appid, b.id);
    if (r === 'in use') inUse = true; else done(r);
  }).then(() => { if (inUse) openInUse(b.name, [b], 'recover', () => recover(key, b, done)); });
}

export function openCleanup(g: GameView, heading = 'Free up space'): void {
  const picked = new Set<string>();
  const chosen = () => g.backups.filter((b) => picked.has(b.id));
  const info = h('p', { class: 'num', 'aria-live': 'polite' });
  const remove = h('button', { class: 'danger', type: 'button', onclick: confirmDelete }, 'Delete');
  const update = () => {
    const list = chosen();
    info.textContent = list.length ? `${plural(list.length, 'backup')} selected, ${size(totalSize(list))}` : 'Nothing selected';
    remove.disabled = !list.length;
    remove.textContent = list.length ? `Delete ${plural(list.length, 'backup')}` : 'Delete';
  };

  const row = (b: BackupInfo) => {
    const kept = keptBecause(g.backups, b);
    const why = kept ? KEPT[kept === 'latest' && newestDamaged(g.backups) ? 'good' : kept] : b.reason === 'pre-restore' && 'Your saves from just before you restored an older backup';
    const box = h('input', { type: 'checkbox', disabled: Boolean(kept), onchange: (e) => { if (inputOf(e).checked) picked.add(b.id); else picked.delete(b.id); update(); } });
    return h('label', { class: kept ? 'pick kept' : 'pick' }, box,
      h('span', {}, h('span', { class: 'num' }, date(b.createdAt)), recencyTag(g.backups, b),
        REASONS[b.reason] && h('span', { class: 'tag' }, REASONS[b.reason]), b.pinned && h('span', { class: 'tag' }, 'Pinned'), b.damaged && h('span', { class: 'tag bad' }, 'Damaged'),
        why && h('div', { class: 'dim small' }, why)),
      h('span', { class: 'num dim' }, size(b.bytes)));
  };
  const choose = [
    title(heading),
    h('p', { class: 'dim' }, `${g.name} has ${plural(g.backups.length, 'backup')} using ${size(totalSize(g.backups))}. Choose the ones you no longer need.`),
    h('div', { class: 'picks' }, g.backups.map(row)),
    info,
    h('div', { class: 'actions' }, cancel(), remove)];

  function confirmDelete(): void {
    const list = chosen(), n = plural(list.length, 'backup');
    const back = h('button', { type: 'button', onclick: () => { dialog.replaceChildren(...choose); remove.focus(); } }, 'Go back');
    const them = list.length === 1 ? ['It moves', 'it'] : ['They move', 'them'];
    dialog.replaceChildren(
      title(`Delete ${n} of ${g.name}?`),
      h('ul', { class: 'num' }, list.map((b) => h('li', {}, `${date(b.createdAt)}, ${size(b.bytes)}`))),
      ...(onlyDamagedLeft(g) ? [h('p', { class: 'caution' }, 'You have no saves on this PC and no good backup. Some files in these may still be usable.')] : []),
      h('p', { class: 'dim num' }, `${them[0]} to the Trash, where you can recover ${them[1]} for ${TRASH_DAYS} days. The ${size(totalSize(list))} is freed after that, or as soon as you empty it.${latestBackup(g.backups) ? ` Your ${newestDamaged(g.backups) ? 'last good' : 'latest'} backup is kept.` : ''}`),
      h('div', { class: 'actions' }, back, h('button', { class: 'danger', type: 'button', onclick: () => {
        dialog.close();
        removeAll(g, list, (count) => toast(`${plural(count, 'backup')} deleted`, false, { label: 'View', onclick: () => go('trash') }));
      } }, 'Confirm')));
    back.focus(); // pressing Enter by habit must not delete anything
  }

  update();
  dialog.replaceChildren(...choose);
  show();
}

/** Asks first, with a stronger warning when the damaged backups may be all that is left. */
export function deleteDamaged(g: GameView, b: BackupInfo): void {
  const remove = () => removeAll(g, [b], () => toast('Damaged backup moved to the Trash', false, { label: 'Undo', onclick: () => {
    const item = current().trash.find((t) => t.appid === g.appid && t.createdAt === b.createdAt); // its id may have changed on the way
    if (item) recover(`game-${g.appid}`, item); else toast('That backup is no longer in the Trash.', true);
  } }));
  const back = cancel(), usable = usableFiles(b);
  dialog.replaceChildren(
    title('Delete this damaged backup?'),
    h('p', { class: 'num' }, `${g.name}, ${date(b.createdAt)}, ${size(b.bytes)}`),
    ...(onlyDamagedLeft(g) ? [h('p', { class: 'caution num' }, `You have no saves on this PC and no good backup.${usable ? ` ${usable.toLocaleString()} of its ${plural(b.files, 'file')} may still be usable.` : ''}`)] : []),
    h('p', { class: 'dim' }, `It moves to the Trash, where you can recover it for ${TRASH_DAYS} days.`),
    h('div', { class: 'actions' }, back, h('button', { class: 'danger', type: 'button', onclick: () => { dialog.close(); remove(); } }, 'Delete')));
  show();
  back.focus();
}

/** For a full drive: first pick where to make room. */
export function openDrive(): void {
  const v = current();
  const games = v.games.filter((g) => canDelete(g.backups)).sort((a, b) => totalSize(b.backups) - totalSize(a.backups));
  const item = (name: string, facts: string, button: string, onclick: () => void) => h('li', {},
    h('div', {}, h('strong', {}, name), h('div', { class: 'dim num' }, facts)),
    h('button', { type: 'button', onclick }, button));
  const facts = (list: { bytes: number }[]) => `${plural(list.length, 'backup')}, ${size(totalSize(list))}`;
  dialog.replaceChildren(
    title(`Free up space on ${driveName(v.settings.backupDir)}`),
    h('p', { class: 'dim num' }, `${size(v.freeBytes ?? 0)} of ${size(v.totalBytes ?? 0)} is free.${games.length ? ' These games use the most space for backups.' : ''}`),
    h('ul', { class: 'rows plain' },
      v.trash.length > 0 && item('Trash', facts(v.trash), 'Open Trash', () => { dialog.close(); go('trash'); }), // the quickest way to get space
      games.map((g) => item(g.name, facts(g.backups), 'Choose backups', () => openCleanup(g)))),
    h('div', { class: 'actions' }, cancel('Close')));
  show();
}

export function askEmpty(items: TrashItem[]): void {
  const n = plural(items.length, 'backup'), back = cancel();
  dialog.replaceChildren(
    title('Empty the Trash?'),
    h('p', { class: 'caution num' }, `${n} will be gone for good. This cannot be undone.`),
    h('p', { class: 'dim num' }, `This frees ${size(totalSize(items))} on drive ${driveName(current().settings.backupDir)}.`),
    h('div', { class: 'actions' }, back, h('button', { class: 'danger', type: 'button', onclick: () => {
      dialog.close();
      run('trash', 'Deleting', async () => {
        const r = await saver.call('emptyTrash', items.map(({ appid, id }) => ({ appid, id })));
        if (r.deleted) toast(`${size(r.bytes)} freed`);
        if (r.failed) toast(`${plural(r.failed, 'backup')} could not be deleted and ${r.failed === 1 ? 'is' : 'are'} still in the Trash: ${r.error}`, true);
      });
    } }, `Delete ${n} permanently`)));
  show();
  back.focus();
}
