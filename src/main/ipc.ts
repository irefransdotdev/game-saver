// Answers requests from the window. The list of them is in shared/api.ts.
import { app, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import type { Api } from '../shared/api.ts';
import { errorMessage } from '../shared/errors.ts';
import { cacheSize, clearCache } from './data/cache.ts';
import { safeFolderName } from './engine/backup.ts';
import { searchedFolders } from './engine/played.ts';
import { locateSaves, openFolder, pickFolder } from './folders.ts';
import { isOverlay, overlayAction, overlaySample } from './overlay.ts';
import { forgetPictures } from './pictures.ts';
import { applyLoginItem, restart } from './startup.ts';
import { state } from './state.ts';
import { notify, updateTray } from './tray.ts';
import { openProject, openRelease } from './updates.ts';
import { hasWindow, isOurs, openedWindow } from './window.ts';

const SHARED = [{ name: 'Shared game save', extensions: ['gamesave'] }];

type Handlers = { [K in keyof Api]: (...args: Parameters<Api[K]>) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>> };

const handlers: Handlers = {
  async view() {
    if (state.ready) return { ready: true, version: app.getVersion(), update: state.updates.state, check: state.engine.checkState, ...(await state.engine.view()) };
    if (state.last && !state.startError) return { ready: true, refreshing: true, progress: state.progress, version: app.getVersion(), update: state.updates.state, ...state.last.view };
    return { ready: false, error: state.startError, progress: state.progress };
  },
  retry: () => restart(),
  cacheSize: () => cacheSize(app.getPath('userData')),
  async clearCache() {
    await clearCache(app.getPath('userData'));
    forgetPictures();
    await state.engine.scan({ fresh: true });
  },
  async rescan() { await state.engine.scan(); await state.engine.quickLook({ recheck: true }).catch(() => {}); }, // an unavailable drive is shown elsewhere
  refreshDatabase: () => state.engine.scan({ refreshDatabase: true }),
  backup: (appid) => state.engine.backup(appid),
  backupAll: () => state.engine.backupAll(),
  backupAccounts: (appid, id) => state.engine.backupAccounts(appid, id),
  previewRestore: (appid, id, move) => state.engine.previewRestore(appid, id, move),
  restore: (appid, id, move, playing) => state.engine.restore(appid, id, move, playing),
  async play(appid) {
    const game = state.engine.games.get(appid)?.game;
    if (!game?.installPath) throw new Error('This game is not installed.');
    await shell.openExternal(`steam://rungameid/${game.appid}`)
      .catch((e: unknown) => { throw new Error('Could not open Steam. Check that it is installed, then try again.', { cause: e }); });
  },
  async share(appid, id, account) {
    const name = safeFolderName(state.engine.games.get(appid)?.game.name ?? 'Save');
    const r = await dialog.showSaveDialog(openedWindow(), { title: 'Save a file to share', defaultPath: path.join(app.getPath('desktop'), `${name}.gamesave`), filters: SHARED });
    if (r.canceled) return null;
    await state.engine.share(appid, id, account, r.filePath);
    shell.showItemInFolder(r.filePath);
    return path.basename(r.filePath);
  },
  async importShare() {
    const r = await dialog.showOpenDialog(openedWindow(), { title: 'Choose a shared save', filters: SHARED, properties: ['openFile'] });
    return r.canceled ? null : state.engine.importFile(r.filePaths[0]);
  },
  pin: (appid, id, pinned) => state.engine.pin(appid, id, pinned),
  checkBackups: () => state.engine.checkBackups(),
  checkGame: (appid) => state.engine.checkGame(appid),
  deleteBackups: (appid, ids) => state.engine.deleteBackups(appid, ids),
  recoverBackup: (appid, id) => state.engine.recoverBackup(appid, id),
  emptyTrash: (backups) => state.engine.emptyTrash(backups),
  hideWarning: (target) => state.engine.hideWarning(target),
  async updateSettings(patch) { await state.engine.updateSettings(patch); applyLoginItem(); updateTray(); if (patch.cardCorner) overlaySample(); },
  findBackups: () => state.engine.findBackups(),
  async pickLocation() {
    const dir = await pickFolder('Choose where to keep your backups', state.engine.settings.backupDir);
    if (dir === null) return null;
    const wasAway = state.engine.away !== null;
    if (await state.engine.findBackups() && wasAway && dir.toLowerCase() === state.engine.settings.backupDir.toLowerCase()) return null; // put back with the folder picker
    return state.engine.planLocation(dir);
  },
  changeLocation: (dir, move) => state.engine.changeLocation(dir, move),
  addFolder: (appid) => locateSaves(appid),
  removeFolder: (appid, folder) => state.engine.removeFolder(appid, folder),
  findSaves: (appid) => state.engine.findSaves(appid),
  searchedFolders: () => searchedFolders(state.engine.env, [...state.engine.games.values()].flatMap((s) => s.game.installPath ?? []), state.engine.settings.backupDir),
  useSuggestion: (appid, place) => state.engine.useSuggestion(appid, place),
  hideSuggestion: (appid, place) => state.engine.hideSuggestion(appid, place),
  async openSuggestion(appid, place) { await openFolder(state.engine.suggestion(appid, place).path); },
  async openSaveFolder(appid, index) { await openFolder(state.engine.games.get(appid)?.folders[index]?.path); },
  async openGameFolder(appid) { await openFolder(state.engine.games.get(appid)?.game.installPath ?? undefined); },
  async openBackup(appid, id) { await openFolder(await state.engine.snapshotDir(appid, id)); },
  async openBackups(appid) { await openFolder(await state.engine.backupsDir(appid)); },
  async openBackupDir() { await openFolder(state.engine.settings.backupDir); },
  checkForUpdates: () => state.updates.check(),
  installUpdate: () => state.updates.install(),
  openRelease: () => openRelease(),
  openProject: () => openProject(),
  overlay: (action) => overlayAction(action),
};

export function answerWindow(): void {
  ipcMain.handle('call', async (event, name: string, args: unknown[]) => {
    if (!(name === 'overlay' ? isOverlay(event.sender) : isOurs(event.sender)) || !Object.hasOwn(handlers, name)) return { error: 'Unknown request' };
    if (!state.ready && !['view', 'retry'].includes(name)) { // the list may be from last time: act only on checked facts
      await state.starting;
      if (!state.ready) return { error: state.startError ?? 'Still starting up. Try again in a moment.' };
    }
    try { return { value: await (handlers[name as keyof Api] as (...a: unknown[]) => unknown)(...args) }; }
    catch (e) {
      if (!hasWindow() && !state.quitting) notify('Game Saver', errorMessage(e), 'error'); // the window was closed meanwhile
      return { error: errorMessage(e) };
    }
  });
}
