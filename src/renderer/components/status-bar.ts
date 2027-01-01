import type { Progress } from '../../shared/types.ts';
import { installUpdate } from '../actions.ts';
import { progressBar } from './progress.ts';
import { $, h } from '../dom.ts';
import { progressText, size } from '../format.ts';
import { current, ui } from '../state.ts';

export function renderStatus(): void {
  if (!ui.view?.ready) return;
  const { settings: s, freeBytes } = ui.view;
  const p: Progress | null = ui.progress ?? (ui.view.refreshing ? { action: 'scan', step: 'library', done: 0, total: null } : null);
  const { update: u, version } = ui.view;
  const playing = current().games.find((g) => g.running);
  $('status').replaceChildren(
    h('span', { class: `state ${p ? 'changed' : s.autoBackup ? 'ok' : 'none'}` }, p ? progressText(p) : s.autoBackup ? (playing ? `${playing.name} is running. Saves are backed up when it closes` : 'Auto backup on, watching for games to close') : 'Auto backup paused'),
    p ? progressBar(p)
      : freeBytes === null ? h('span', { class: 'bad' }, `${s.backupDir} is not available`) : h('span', { class: 'num', title: s.backupDir }, `${size(freeBytes)} free in ${s.backupDir}`),
    u.status === 'available' ? h('button', { class: 'wanted version', 'data-key': 'update-now', disabled: ui.busy.has('update'), onclick: installUpdate }, `Update to ${u.version}`)
      : h('span', { class: 'version num' }, u.status === 'downloading' ? `Downloading update, ${u.percent}%` : u.status === 'installing' ? 'Installing update' : `Version ${version}`));
}
