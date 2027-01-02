import { CORNERS } from '../../shared/labels.ts';
import type { Corner, Progress, Settings } from '../../shared/types.ts';
import { call, checkForUpdates, clearCache, installUpdate } from '../actions.ts';
import { awayWarning, offWhileAway } from '../components/away.ts';
import { changeLocation } from '../dialogs/location.ts';
import { openSearched } from '../dialogs/searched.ts';
import { h, icon, inputOf, options, richSelect, spinner } from '../dom.ts';
import type { Child, Children } from '../dom.ts';
import { ago, checkingText, date, plural, size, updateText } from '../format.ts';
import { current, go, refresh, run, saver, toast, ui } from '../state.ts';

/** Counts on the button without redrawing the page. */
export function updateCheck(p: Progress): void {
  if (p.action !== 'check' || p.done === p.total || p.total === null) return;
  if (!p.only && ui.view?.ready && ui.view.check) ui.view.check.running = { done: p.done, total: p.total }; // for the next redraw
  const label = document.querySelector(`[data-key=${p.only ? `check-${p.appid}` : 'check'}] .num`);
  if (label) label.textContent = checkingText(p.done, p.total);
}

function checkRow(): HTMLElement {
  const { check } = current();
  const running = check?.running, busy = running || ui.busy.has('check');
  const last = check?.last;
  const about = 'Reads every backup again and makes sure no file was lost or changed.';
  let help = `${about} ${busy ? 'You can keep using Game Saver.' : 'It cannot repair a damaged backup. Never checked.'}`;
  if (last && !busy) {
    const bad = last.damaged.length, fine = last.checked - bad;
    const found = bad ? `${plural(fine, 'backup')} ${fine === 1 ? 'is' : 'are'} fine, ${bad} ${bad === 1 ? 'is' : 'are'} damaged.`
      : fine > 1 ? `${last.unreadable ? '' : 'All '}${plural(fine, 'backup')} are fine.`
      : fine ? `${last.unreadable ? '1' : 'Your'} backup is fine.` : last.unreadable ? '' : 'There are no backups yet.';
    help = [`Checked ${ago(last.at)}.`, found, last.unreadable && `${plural(last.unreadable, 'backup')} could not be checked.`].filter(Boolean).join(' ');
  }
  return h('div', { class: 'setting' },
    h('div', {}, h('strong', {}, 'Check backups'), h('div', { class: 'dim' }, help),
      !busy && last?.damaged.map((b) => h('div', { class: 'damagedline' }, h('span', {}, `${b.name}, ${date(b.createdAt)}`),
        current().games.some((g) => g.appid === b.appid && g.backups.some((x) => x.id === b.id)) && h('button', { class: 'link', 'data-key': `damaged-${b.appid}-${b.id}`, 'aria-label': `View ${b.name}`, onclick: () => go('game', b.appid) }, 'View game')))),
    h('button', { 'data-key': 'check', ...offWhileAway(Boolean(busy)), onclick: () => run('check', 'Checking', () => saver.call('checkBackups')) },
      busy && spinner(), h('span', { class: 'num' }, running ? checkingText(running.done, running.total) : busy ? 'Checking' : last ? 'Check again' : 'Check now')));
}

/** Chosen but not saved yet, which can take until a running backup is done. The page already shows it. */
let unsaved: Partial<Settings> = {};
/** A choice made while an earlier one is being saved is saved right after it. */
function update(patch: Partial<Settings>): void {
  unsaved = { ...unsaved, ...patch };
  void run('settings', '', async () => {
    try {
      for (let sent: Partial<Settings> | null = null; sent !== unsaved;) { sent = unsaved; await saver.call('updateSettings', sent); }
    } finally { unsaved = {}; }
  });
}

export function settingsPage(): Children {
  const { settings, database: d, update: u, version } = current();
  const s = { ...settings, ...unsaved };
  const row = (id: string | null, title: string, help: string | Child[], control: HTMLElement) => h('div', { class: 'setting' }, h('div', {}, id ? h('label', { for: id }, title) : h('strong', {}, title), h('div', { class: 'dim' }, help)), control);
  const check = (id: string, key: 'autoBackup' | 'startWithWindows' | 'findByPlay' | 'findByName') => h('input', { type: 'checkbox', id, 'data-key': id, checked: s[key], onchange: (e) => update({ [key]: inputOf(e).checked }) });
  return [
    h('h1', {}, 'Settings'), awayWarning(true),
    row(null, 'Backup location', [h('div', { class: 'path' }, s.backupDir), 'You can move your existing backups when you change this.'],
      h('div', { class: 'actions' }, h('button', { 'data-key': 'open-dir', ...offWhileAway(), onclick: () => call('openBackupDir') }, 'Open folder'),
        h('button', { 'data-key': 'change-dir', disabled: ui.busy.has('settings'), onclick: changeLocation }, icon('folder'), 'Change location'))),
    row('auto', 'Auto backup when a game closes', 'Works while Game Saver is open or in the tray. Games you played while it was closed are backed up when it opens.', check('auto', 'autoBackup')),
    row('corner', 'Backup card position', 'The corner of the screen that shows the backup after you close a game.',
      richSelect({ id: 'corner', 'data-key': 'corner', onchange: (e) => update({ cardCorner: (e.target as HTMLSelectElement).value as Corner }) }, options(CORNERS, s.cardCorner))),
    row('login', 'Start with Windows', 'Opens quietly in the tray when you sign in.', check('login', 'startWithWindows')),
    row('keep', 'Backups to keep per game', 'Older ones are deleted for good after a new backup, not moved to the Trash. Pin a backup to keep it. Shared ones, and those tagged Previous, are always kept.',
      h('input', { type: 'number', id: 'keep', 'data-key': 'keep', min: 1, max: 100, value: s.keep, onchange: (e) => update({ keep: inputOf(e).valueAsNumber }) })),
    checkRow(),
    row(null, 'Cache', `Game pictures, the save list and the last results${ui.cacheBytes === undefined ? '' : `, ${size(ui.cacheBytes)}`}. They make the app open faster and are downloaded again when needed. Your backups and settings are kept.`,
      h('button', { 'data-key': 'cache', disabled: ui.busy.has('cache'), onclick: clearCache }, icon('uninstalled'), ui.busy.get('cache') ?? 'Clear cache')),
    h('h2', { class: 'part' }, 'Finding saves'),
    h('p', { class: 'dim partnote' }, 'Game Saver already knows where most games save. For the others, it can look for the folder in two ways. It only suggests: you choose which folder to use.'),
    row('find-play', 'Look for files that changed while you played', s.findByPlay ? 'When a game saves, its files change. Game Saver looks for them after you close the game, or when you click Scan.' : 'Off. Game Saver does not look after you close a game, and the Scan button is hidden.', check('find-play', 'findByPlay')),
    row('find-name', "Look for folders with the game's name", s.findByName ? 'For example, a folder called Elden Ring in your Documents. Also finds saves from before you had Game Saver.' : "Off. Folders with the game's name are not suggested.", check('find-name', 'findByName')),
    row(null, 'Folders searched', 'Searching only reads. It never changes, moves or uploads your files.',
      h('button', { 'data-key': 'searched', onclick: openSearched }, icon('folder'), 'View folders')),
    row(null, 'Save location database', d.games ? `Knows ${plural(d.games, 'game')}. Last checked ${ago(d.checkedAt)}. Checked weekly.` : 'Not downloaded yet.',
      h('button', { 'data-key': 'db', disabled: ui.busy.has('db'), onclick: () => run('db', 'Updating', async () => { await saver.call('refreshDatabase'); await refresh(); if (!current().warnings.length) toast('Save database is up to date'); }) }, ui.busy.get('db') ?? 'Update now')),
    h('h2', { class: 'part' }, 'About'),
    row(null, `Game Saver ${version}`, updateText(u), h('div', { class: 'actions' },
      h('button', { 'data-key': 'release', onclick: () => call('openRelease') }, "What's new"),
      u.status === 'available' ? h('button', { class: 'primary', 'data-key': 'update', disabled: ui.busy.has('update'), onclick: installUpdate }, icon('import'), 'Update now')
        : h('button', { 'data-key': 'update', disabled: !['idle', 'latest'].includes(u.status) || ui.busy.has('update'), onclick: checkForUpdates }, ui.busy.get('update') ?? (u.status === 'checking' ? 'Checking' : 'Check for updates')))),
    row(null, 'Project page', 'Help, source code and all versions.', h('button', { 'data-key': 'project', onclick: () => call('openProject') }, icon('github'), 'Open GitHub')),
  ];
}
