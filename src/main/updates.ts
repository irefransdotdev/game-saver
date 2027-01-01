// Connects updates from GitHub Releases to the window and tray.
import { app, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { state } from './state.ts';
import { Updates } from './system/updates.ts';
import type { UpdateSource } from './system/updates.ts';
import { notify, updateTray } from './tray.ts';
import { hasWindow, send } from './window.ts';

const RELEASES = 'https://github.com/irefransdotdev/game-saver/releases';
const EVERY = 6 * 60 * 60 * 1000;

function source(): UpdateSource | null {
  if (!app.isPackaged) return null;
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = null;
  autoUpdater.autoDownload = false; // the user decides when
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  return autoUpdater;
}

/** Needs the engine. */
export function createUpdates(): void {
  let announced: string | null = null;
  state.updates = new Updates({
    source: source(),
    idle: () => state.engine.idle(),
    onChange(now) {
      send('update', now);
      updateTray();
      if (now.status !== 'available' || now.version === announced) return;
      announced = now.version;
      if (!hasWindow()) notify(`Game Saver ${now.version} is available`, 'Click to open Game Saver, then choose Update.');
    },
  });
}

/** Being offline is normal, so checks nobody asked for fail quietly. */
export function watchForUpdates(): void {
  const check = () => { state.updates.check().catch(() => {}); };
  check();
  setInterval(check, EVERY);
}

export const openRelease = () => shell.openExternal(state.updates.state.version ? `${RELEASES}/tag/v${encodeURIComponent(state.updates.state.version)}` : RELEASES);
