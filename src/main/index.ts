// Where the app starts.
import { app, Menu, nativeTheme } from 'electron';
import { loadLastView } from './data/cache.ts';
import { answerWindow } from './ipc.ts';
import { allowPictures, servePictures } from './pictures.ts';
import { createEngine, restart } from './startup.ts';
import { state } from './state.ts';
import { createTray } from './tray.ts';
import { createUpdates, watchForUpdates } from './updates.ts';
import { createWindow, lowerPriority, showWindow } from './window.ts';

if (process.env.GAME_SAVER_DATA) app.setPath('userData', process.env.GAME_SAVER_DATA);
app.setAppUserModelId('GameSaver.Desktop');
allowPictures();

// The window is simple, and games need the graphics card more than we do.
app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('before-quit', (e) => {
    state.quitting = true;
    state.engine?.stopCheck(); // it only reads, so quitting need not wait for all of it
    if (!state.engine?.activity) return;
    e.preventDefault(); // never stop halfway through a backup or restore
    state.engine.idle().then(() => app.quit());
  });
  app.on('window-all-closed', () => { /* keep running in the tray */ });
  app.whenReady().then(start);
}

async function start(): Promise<void> {
  nativeTheme.themeSource = 'dark';
  Menu.setApplicationMenu(null);
  createEngine();
  createUpdates();
  state.last = loadLastView(app.getPath('userData'), app.getVersion());
  servePictures();
  answerWindow();
  if (process.argv.includes('--hidden')) lowerPriority(true);
  else createWindow();
  createTray();
  await restart();
  watchForUpdates();
}
