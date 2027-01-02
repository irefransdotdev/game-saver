import { TRASH_DAYS, daysLeft, totalSize } from '../../shared/cleanup.ts';
import type { TrashItem } from '../../shared/types.ts';
import { awayWarning } from '../components/away.ts';
import { askEmpty } from '../dialogs/cleanup.ts';
import { h, icon } from '../dom.ts';
import type { Children } from '../dom.ts';
import { REASONS, date, plural, size } from '../format.ts';
import { current, run, saver, toast, ui } from '../state.ts';

const recover = (b: TrashItem) => run(`trash-${b.appid}-${b.id}`, 'Recovering', async () => {
  const r = await saver.call('recoverBackup', b.appid, b.id);
  toast(r.pinned ? `${r.name}: backup recovered and pinned, so it is not removed automatically` : `${r.name}: backup recovered`);
});

function row(b: TrashItem): HTMLElement {
  const left = b.deletedAt === null ? null : daysLeft(b.deletedAt);
  return h('li', {},
    h('div', { class: 'num' }, h('strong', {}, b.name), REASONS[b.reason] && h('span', { class: 'tag' }, REASONS[b.reason]), b.pinned && h('span', { class: 'tag' }, 'Pinned'), b.damaged && h('span', { class: 'tag bad' }, 'Damaged'),
      h('div', { class: 'dim' }, `Backup from ${date(b.createdAt)}, ${size(b.bytes)}`)),
    left !== null && h('span', { class: `num small ${left < 10 ? 'soon' : 'dim'}` }, `${plural(left, 'day')} left`),
    h('button', { 'aria-label': `Recover backup of ${b.name} from ${date(b.createdAt)}`, 'data-key': `rec-${b.appid}-${b.id}`, disabled: ui.busy.has(`trash-${b.appid}-${b.id}`) || ui.busy.has('trash'), onclick: () => recover(b) }, icon('restore'), 'Recover'));
}

export function trashPage(): Children {
  const items = current().trash ?? [];
  const warn = awayWarning();
  if (warn) return [h('h1', {}, 'Trash'), warn];
  const note = `Each one is removed for good after ${TRASH_DAYS} days.`;
  return [
    h('div', { class: 'head trash' },
      h('div', {}, h('h1', {}, 'Trash'), h('div', { class: 'dim num' }, items.length ? `${plural(items.length, 'backup')}, ${size(totalSize(items))}. ${note}` : note)),
      items.length > 0 && h('button', { class: 'outline', 'data-key': 'empty-trash', disabled: ui.busy.has('trash'), onclick: () => askEmpty(items) }, icon('trash'), `Empty ${plural(items.length, 'backup')}`)),
    items.length
      ? h('ul', { class: 'rows trashed' }, items.map(row))
      : h('div', { class: 'empty' }, h('h2', {}, 'The Trash is empty'), h('p', {}, `Backups you delete stay here for ${TRASH_DAYS} days, so you can recover them.`)),
  ];
}
