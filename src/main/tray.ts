// The icon next to the clock: what the app is doing, its menu, and notifications.
import { app, Menu, Tray } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { errorMessage } from '../shared/errors.ts';
import { backupAllLabel } from '../shared/labels.ts';
import type { UpdateState } from '../shared/types.ts';
import { openFolder } from './folders.ts';
import { resource } from './paths.ts';
import { state } from './state.ts';
import { hasWindow, openWindow, send, showWindow, windowEvents } from './window.ts';

let tray: Tray | undefined, trayState = '';
/** Where a click on the notification now showing leads. */
let clickPage: string | undefined;

export function createTray(): void {
  tray = new Tray(resource('tray-busy.ico'));
  tray.on('click', showWindow);
  tray.on('balloon-click', () => openWindow(clickPage));
  updateTray();
  windowEvents.on('opened', () => { if (state.lastError) { state.lastError = null; updateTray(); } }); // seen
  windowEvents.on('closed', () => {
    if (state.quitting || !state.ready || state.engine.settings.trayHintShown) return;
    notify('Game Saver is still running', 'It backs up your saves from here. Right-click the icon to quit.');
    state.engine.updateSettings({ trayHintShown: true }).catch(() => {});
  });
}

type TrayIcon = 'on' | 'busy' | 'paused' | 'error';

/** The indicator next to the clock. */
function trayStatus(): [icon: TrayIcon, text: string] {
  if (state.startError) return ['error', 'Could not start. Click to see why'];
  if (!state.ready) return ['busy', 'Starting'];
  const { activity, finding } = state.engine, a = activity ?? (finding === null ? null : { action: 'find' as const, name: finding });
  if (a) return ['busy', `${{ backup: 'Backing up', restore: 'Restoring', move: 'Moving', check: 'Checking the backups of', find: 'Looking for the saves of' }[a.action]} ${a.name}`];
  if (state.engine.away) return ['error', "Your backups can't be reached"];
  if (state.lastError) return ['error', state.lastError];
  if (!state.engine.settings.autoBackup) return ['paused', 'Auto backup paused'];
  const [name] = state.engine.playing();
  return ['on', name ? `${name} is running. Saves are backed up when it closes` : 'Watching for games to close'];
}

const menuDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** e.g. "Last backup: Deadpool, Jan 1, 6:50 PM" */
function lastBackup(): string {
  if (state.ready && state.engine.away) return "Can't check backups right now";
  let best: { name: string; at: number } | null = null;
  for (const { game, backups } of state.engine.games.values()) {
    for (const b of backups) if (['manual', 'auto'].includes(b.reason) && !b.damaged && b.createdAt > (best?.at ?? 0)) best = { name: game.name, at: b.createdAt };
  }
  return best ? `Last backup: ${best.name}, ${menuDate.format(best.at)}` : 'No backups yet';
}

/** While an update is being handled, the menu says so instead of offering to check. */
const CHECK_LABELS: Partial<Record<UpdateState['status'], string>> = { checking: 'Checking for updates', downloading: 'Downloading update', installing: 'Installing update' };

function trayMenu(icon: TrayIcon, text: string, backupText: string, all: ReturnType<typeof backupAllLabel>): Menu {
  const on = state.ready && state.engine.settings.autoBackup;
  const item = (picture: string, label: string, click: () => void, enabled = true): MenuItemConstructorOptions => ({ label: label.replaceAll('&', '&&'), icon: resource(`menu/${picture}.png`), click, enabled });
  const update = state.updates.state;
  return Menu.buildFromTemplate([
    item(`dot${icon[0].toUpperCase()}${icon.slice(1)}`, text, showWindow),
    ...(state.ready ? [item('ok', backupText, showWindow)] : []),
    { type: 'separator' },
    item('open', 'Open Game Saver', showWindow),
    ...(update.status === 'available' ? [item('import', `Update to ${update.version}`, () => { state.updates.install().catch((e) => notify('Game Saver', errorMessage(e), 'error')); })] : []),
    item('save', all.text, backupAllFromTray, state.ready && !state.engine.activity && all.count > 0),
    item('folder', 'Open backups folder', () => openFolder(state.engine.settings.backupDir).catch((e) => notify('Game Saver', errorMessage(e), 'error')), state.ready && !state.engine.away),
    { type: 'separator' },
    item(on || !state.ready ? 'pause' : 'play', on || !state.ready ? 'Pause auto backup' : 'Resume auto backup',
      () => state.engine.updateSettings({ autoBackup: !on }).then(() => { updateTray(); send('changed'); }, (e) => notify('Could not change setting', errorMessage(e), 'error')), state.ready),
    item('settings', 'Settings', () => openWindow('settings')),
    ...(update.status === 'available' ? [] : [item('rescan', CHECK_LABELS[update.status] ?? 'Check for updates', checkFromTray, ['idle', 'latest'].includes(update.status))]),
    { type: 'separator' },
    item('quit', 'Quit Game Saver', () => app.quit()),
  ]);
}

export function updateTray(): void {
  if (!tray) return;
  const [icon, text] = trayStatus();
  const backupText = lastBackup();
  const all = state.ready ? backupAllLabel([...state.engine.games.values()]) : { count: 0, text: 'Back up games' };
  const shown = `${icon}|${text}|${state.ready}|${backupText}|${all.text}|${state.updates.state.status}|${state.updates.state.version}`;
  if (shown === trayState) return; // avoid needless work and flicker
  trayState = shown;
  tray.setImage(resource(`tray-${icon}.ico`));
  tray.setToolTip(`Game Saver: ${text}`.slice(0, 127)); // Windows' limit
  tray.setContextMenu(trayMenu(icon, text, backupText, all));
}

async function backupAllFromTray(): Promise<void> {
  const r = await state.engine.backupAll().catch((e) => { notify('Backup failed', errorMessage(e), 'error'); return null; });
  if (!r) return;
  if (r.failed.length) notify('Some backups failed', r.failed.map((f) => f.name).join(', '), 'error');
  else notify('Backup finished', `${r.created} backed up, ${r.unchanged} already up to date`);
}

/** Always answers, since there may be no window to show the result in. */
async function checkFromTray(): Promise<void> {
  try { await state.updates.check(); } catch (e) { notify('Game Saver', errorMessage(e), 'error'); return; }
  const { status, version } = state.updates.state;
  if (status === 'latest') notify('Game Saver is up to date', `You have the newest version, ${app.getVersion()}.`);
  if (status === 'available' && hasWindow()) notifyUpdate(version); // without a window, finding it has already been announced
}

export const notifyUpdate = (version: string | null) => notify(`Game Saver ${version} is available`, 'Click to open Game Saver, then choose Update.');

/** page: optional, opened when this notification is clicked. */
export function notify(title: string, content: string, iconType: 'info' | 'error' = 'info', page?: string): void {
  clickPage = page; // an older notification's page must not outlive it
  tray?.displayBalloon({ title, content: content.slice(0, 250), iconType });
}
