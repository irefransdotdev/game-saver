import type { Progress } from '../../shared/types.ts';
import { installUpdate } from '../actions.ts';
import { progressBar } from './progress.ts';
import { $, h } from '../dom.ts';
import { progressText, size } from '../format.ts';
import { current, ui } from '../state.ts';

export function renderStatus(): void {
  if (!ui.view?.ready) return;
  const { settings: s, freeBytes, away } = ui.view;
  const p: Progress | null = ui.progress ?? (ui.view.refreshing ? { action: 'scan', step: 'library', done: 0, total: null } : null);
  const { update: u } = ui.view;
  const playing = current().games.find((g) => g.running);
  $('status').replaceChildren(
    h('span', { class: `state ${p || (away && s.autoBackup) ? 'changed' : s.autoBackup ? 'ok' : 'none'}` }, p ? progressText(p) : s.autoBackup ? (away ? 'Auto backup is waiting for your backups' : playing ? `${playing.name} is running. Saves are backed up when it closes` : 'Auto backup on, watching for games to close') : 'Auto backup paused'),
    p ? progressBar(p)
      : away || freeBytes === null ? h('span', { class: 'bad' }, `${s.backupDir} is ${away === 'folder' ? 'missing' : 'not available'}`) : h('span', { class: 'num', title: s.backupDir }, `${size(freeBytes)} free in ${s.backupDir}`),
    ...(u.status === 'available' ? [h('button', { class: 'wanted update', 'data-key': 'update-now', disabled: ui.busy.has('update'), onclick: installUpdate }, `Update to ${u.version}`)]
      : u.status === 'downloading' || u.status === 'installing' ? [h('span', { class: 'update num' }, u.status === 'downloading' ? `Downloading update, ${u.percent}%` : 'Installing update')] : []));
}
