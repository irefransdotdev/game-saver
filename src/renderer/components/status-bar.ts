import type { Progress } from '../../shared/types.ts';
import { installUpdate } from '../actions.ts';
import { progressBar } from './progress.ts';
import { $, h } from '../dom.ts';
import { progressText, size } from '../format.ts';
import { ui } from '../state.ts';

/** Under Settings: what is going on, the version, and how much room is left for backups. */
export function renderStatus(): void {
  if (!ui.view?.ready) return;
  const { settings: s, freeBytes, away, version } = ui.view;
  const p: Progress | null = ui.progress ?? (ui.view.refreshing ? { action: 'scan', step: 'library', done: 0, total: null } : null);
  const { update: u } = ui.view;
  const updating = u.status === 'downloading' ? `Downloading update, ${u.percent}%` : u.status === 'installing' ? 'Installing update' : null;
  const line = (text: string, title = text, look = '') => h('div', { class: look, title }, text);
  const about = line(`v${version} \u00b7 Auto backup ${s.autoBackup ? 'on' : 'off'}`);
  const gone = (away || freeBytes === null) && line(`${s.backupDir} ${away === 'folder' ? 'is missing' : 'not available'}`, undefined, 'bad');
  const room = gone || line(`${size(freeBytes ?? 0)} free`, s.backupDir);
  $('status').replaceChildren(...(
    p ? [line(progressText(p), undefined, 'job'), progressBar(p)]
    : updating ? [line(updating, undefined, 'job'), h('progress', { ...(u.status === 'downloading' ? { max: 100, value: u.percent } : {}), 'aria-label': updating })]
    : u.status === 'available' ? [h('button', { class: 'wanted', 'data-key': 'update-now', disabled: ui.busy.has('update'), onclick: installUpdate }, `Update to ${u.version}`), about, room]
    : [about, room]));
}
