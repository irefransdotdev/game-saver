import type { Settings } from '../../shared/types.ts';
import { call, checkForUpdates, clearCache, installUpdate } from '../actions.ts';
import { changeLocation } from '../dialogs/location.ts';
import { h, icon, inputOf } from '../dom.ts';
import type { Child, Children } from '../dom.ts';
import { ago, plural, size, updateText } from '../format.ts';
import { current, refresh, run, saver, toast, ui } from '../state.ts';

export function settingsPage(): Children {
  const { settings: s, database: d, update: u, version } = current();
  const update = (patch: Partial<Settings>) => run('settings', '', () => saver.call('updateSettings', patch));
  const row = (id: string | null, title: string, help: string | Child[], control: HTMLElement) => h('div', { class: 'setting' }, h('div', {}, id ? h('label', { for: id }, title) : h('strong', {}, title), h('div', { class: 'dim' }, help)), control);
  const check = (id: string, key: 'autoBackup' | 'startWithWindows') => h('input', { type: 'checkbox', id, 'data-key': id, checked: s[key], onchange: (e) => update({ [key]: inputOf(e).checked }) });
  return [
    h('h1', {}, 'Settings'),
    row(null, 'Backup location', [h('div', { class: 'path' }, s.backupDir), 'You can move your existing backups when you change this.'],
      h('div', { class: 'actions' }, h('button', { 'data-key': 'open-dir', onclick: () => call('openBackupDir') }, 'Open folder'),
        h('button', { 'data-key': 'change-dir', disabled: ui.busy.has('settings'), onclick: changeLocation }, icon('folder'), 'Change location'))),
    row('auto', 'Auto backup when a game closes', 'Works while Game Saver is open or in the tray. Games you played while it was closed are backed up when it opens.', check('auto', 'autoBackup')),
    row('login', 'Start with Windows', 'Opens quietly in the tray when you sign in.', check('login', 'startWithWindows')),
    row('keep', 'Backups to keep per game', 'Older ones are removed after a new backup. Pinned, shared and before-restore backups are always kept.',
      h('input', { type: 'number', id: 'keep', 'data-key': 'keep', min: 1, max: 100, value: s.keep, onchange: (e) => update({ keep: inputOf(e).valueAsNumber }) })),
    row(null, 'Save location database', d.games ? `Knows ${plural(d.games, 'game')}. Last checked ${ago(d.checkedAt)}. Checked weekly.` : 'Not downloaded yet.',
      h('button', { 'data-key': 'db', disabled: ui.busy.has('db'), onclick: () => run('db', 'Updating', async () => { await saver.call('refreshDatabase'); await refresh(); if (!current().warnings.length) toast('Save database is up to date'); }) }, ui.busy.get('db') ?? 'Update now')),
    row(null, 'Cache', `Game pictures, the save list and the last results${ui.cacheBytes === undefined ? '' : `, ${size(ui.cacheBytes)}`}. They make the app open faster and are downloaded again when needed. Your backups and settings are kept.`,
      h('button', { 'data-key': 'cache', disabled: ui.busy.has('cache'), onclick: clearCache }, icon('uninstalled'), ui.busy.get('cache') ?? 'Clear cache')),
    h('h2', { class: 'part' }, 'About'),
    row(null, `Game Saver ${version}`, updateText(u), h('div', { class: 'actions' },
      h('button', { 'data-key': 'release', onclick: () => call('openRelease') }, "What's new"),
      u.status === 'available' ? h('button', { class: 'primary', 'data-key': 'update', disabled: ui.busy.has('update'), onclick: installUpdate }, icon('import'), 'Update now')
        : h('button', { 'data-key': 'update', disabled: !['idle', 'latest'].includes(u.status) || ui.busy.has('update'), onclick: checkForUpdates }, ui.busy.get('update') ?? (u.status === 'checking' ? 'Checking' : 'Check for updates')))),
    row(null, 'Project page', 'Help, source code and all versions.', h('button', { 'data-key': 'project', onclick: () => call('openProject') }, icon('github'), 'Open GitHub')),
  ];
}
