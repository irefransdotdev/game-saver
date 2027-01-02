// Creates the engine, connects it to the window and tray, and runs the first check.
import { app } from 'electron';
import fs from 'node:fs';
import { againNotice, catchUpNotice, damagedNotice, listNames } from '../shared/catch-up.ts';
import { errorMessage } from '../shared/errors.ts';
import { needsBackup, newestDamaged } from '../shared/labels.ts';
import type { Env, SystemAccess } from '../shared/types.ts';
import { saveLastView } from './data/cache.ts';
import { Engine } from './engine/engine.ts';
import { state } from './state.ts';
import * as system from './system/windows.ts';
import { notify, updateTray } from './tray.ts';
import { send } from './window.ts';

let saveTimer: NodeJS.Timeout | undefined;
let caughtUp = false;

export function createEngine(): void {
  let sys: SystemAccess = system;
  if (process.env.GAME_SAVER_ENV && !app.isPackaged) { // lets the UI be tested against a fake Steam folder
    const env = JSON.parse(fs.readFileSync(process.env.GAME_SAVER_ENV, 'utf8')) as Env;
    sys = { ...system, readSystemEnv: async () => env };
  }
  state.engine = new Engine({ dataDir: app.getPath('userData'), sys });
  state.engine.on('changed', () => { send('changed'); updateTray(); rememberView(); });
  state.engine.on('running', () => { send('changed'); updateTray(); });
  state.engine.on('activity', updateTray);
  state.engine.on('progress', (p) => { state.progress = p; send('progress', p); });
  state.engine.on('saves-missing', (g) => {
    send('saves-missing', g);
    notify('Saves are missing', `${g.name} has no saves on this PC any more. Click to restore your last ${newestDamaged(state.engine.games.get(g.appid)?.backups ?? []) ? 'good ' : ''}backup.`, 'error', `game-${g.appid}`);
  });
  state.engine.on('backups-damaged', (found) => {
    const { title, text, page } = damagedNotice(found);
    const only = page ? state.engine.games.get(found[0].appid) : undefined;
    const again = only && newestDamaged(only.backups) && needsBackup(only) ? againNotice(only.game.name) : { title, text };
    notify(again.title, again.text, 'error', page);
  });
  state.engine.on('backups-back', () => {
    state.lastError = null;
    if (caughtUp) void catchUp(true).then(() => state.engine.quickLook()).catch(() => {}); // otherwise the start does it
  });
  state.engine.on('auto-backup', (r) => {
    send('auto-backup', r);
    if (r.status === 'away') { notify(`${r.name} was not backed up`, "Your backups can't be reached. Click to see why. It is backed up once they are back.", 'error', 'all'); return; }
    if (r.status === 'created') notify('Saves backed up', `${r.name}: ${r.files} ${r.files === 1 ? 'file' : 'files'}`);
    state.lastError = r.status === 'failed' ? `Backup failed for ${r.name}` : null;
    updateTray();
    if (r.status === 'failed') notify('Backup failed', `${r.name} was not backed up after you closed it. Click to try again.`, 'error', `game-${r.appid}`);
  });
}

/** One notification for the whole run, not one per game. */
async function catchUp(back = false): Promise<void> {
  try {
    const { created, damaged, failed } = await state.engine.catchUp(() => state.quitting);
    if (created.length) { const { title, text } = catchUpNotice(created, damaged, back); notify(title, text); }
    if (!failed.length) return;
    const names = listNames(failed.map((f) => f.name));
    state.lastError = `Backup failed for ${names}`;
    updateTray();
    notify('Backup failed', `${names}: ${failed[0].error}`, 'error', 'needs');
  } catch (e) { notify('Backup failed', errorMessage(e), 'error'); }
}

/** Many changes can arrive at once (backing up every game), so they are saved together. */
function rememberView(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const view = state.ready && await state.engine.view();
      if (view && !view.away) await saveLastView(app.getPath('userData'), app.getVersion(), state.engine.env.steamPath, view);
    } catch { /* only makes the next start slower */ }
  }, 1000);
}

async function init(): Promise<void> {
  state.startError = null;
  try {
    await state.engine.init();
    state.ready = true;
    state.last = null;
    applyLoginItem();
    rememberView();
  } catch (e) { state.startError = errorMessage(e); }
  updateTray();
  send('changed');
  if (state.ready && !caughtUp) { caughtUp = true; void catchUp().then(() => state.engine.quickLook()).catch(() => {}); } // not awaited: it must not delay the start
}

/** Runs the first check, or tries again after it failed. */
export const restart = () => (state.starting = init());

export function applyLoginItem(): void {
  if (process.env.GAME_SAVER_DATA) return; // test profile
  app.setLoginItemSettings({
    openAtLogin: state.engine.settings.startWithWindows, name: 'Game Saver', path: process.execPath,
    args: app.isPackaged ? ['--hidden'] : [`"${app.getAppPath()}"`, '--hidden'],
  });
}
