// What the buttons do.
import type { Api } from '../shared/api.ts';
import { errorMessage } from '../shared/errors.ts';
import type { GameView } from '../shared/types.ts';
import { plural } from './format.ts';
import { current, go, measureCache, refresh, run, saver, toast, ui } from './state.ts';

export const call = <K extends keyof Api>(name: K, ...args: Parameters<Api[K]>) => saver.call(name, ...args).catch((e) => toast(errorMessage(e), true));
export const backup = (g: GameView) => run(`game-${g.appid}`, 'Backing up', async () => {
  const r = await saver.call('backup', g.appid);
  toast(r.status === 'created' ? `${g.name}: ${plural(r.files, 'file')} backed up` : r.status === 'unchanged' ? `${g.name} is already backed up` : `No saves found for ${g.name}`);
});
const isPlaying = (appid: number) => Boolean(ui.view?.ready && ui.view.games.some((g) => g.appid === appid && g.running));
/** Busy until Steam says the game runs. It may never start, for example while Steam updates it, so the wait ends by itself. */
export const play = (g: GameView) => run(`play-${g.appid}`, 'Starting', async () => {
  await saver.call('play', g.appid);
  for (const end = Date.now() + 30_000; Date.now() < end && !isPlaying(g.appid);) await new Promise((r) => { setTimeout(r, 250); });
});
export const backupAll = () => run('all', 'Backing up', async () => {
  const r = await saver.call('backupAll');
  toast(`${r.created} backed up, ${r.unchanged} already up to date`);
  for (const f of r.failed) toast(`${f.name}: ${f.error}`, true);
});
/** Its own key, so the game's buttons show no spinner while the folder is being chosen. */
export const addFolder = (g: GameView) => run(`add-${g.appid}`, '', async () => { if (await saver.call('addFolder', g.appid)) toast('Save folder added'); });
/** Games that were searched in vain, so their page says what to do next. */
export const searched = new Set<number>();
export const findSaves = (g: GameView) => run(`scan-${g.appid}`, '', async () => {
  const found = await saver.call('findSaves', g.appid);
  if (found === 'none') searched.add(g.appid); else searched.delete(g.appid);
  if (found === 'saves') toast('Saves found');
});
/** Opens the save folder. A game with several shows its page, where each one is listed. */
export const viewLocation = (g: GameView) => (g.folders.length === 1 ? call('openSaveFolder', g.appid, 0) : go('game', g.appid));
/** Opens the folder with every backup of this game. */
export const viewBackups = (g: GameView) => call('openBackups', g.appid);
export const importSave = () => run('import', '', async () => {
  const r = await saver.call('importShare');
  if (!r) return;
  await refresh();
  go('game', r.appid);
  toast(`${r.name}: shared save added. Choose Restore to use it.`);
});
export const checkForUpdates = () => run('update', 'Checking', async () => {
  await saver.call('checkForUpdates');
  await refresh();
  if (current().update.status === 'latest') toast('You have the newest version');
});
/** The app closes and opens again when this is done. */
export const installUpdate = () => run('update', 'Updating', () => saver.call('installUpdate'));
export const clearCache = () => run('cache', 'Clearing', async () => {
  await saver.call('clearCache');
  await refresh();
  toast(current().warnings.length ? 'Cache cleared. The save list could not be downloaded again, so the old copy was kept.' : 'Cache cleared');
  await measureCache();
});
