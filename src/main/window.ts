// The one window. Closing it leaves the app running in the tray.
import { app, BrowserWindow } from 'electron';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type { Messages } from '../shared/api.ts';
import { PAGE, PRELOAD, resource } from './paths.ts';
import { state } from './state.ts';

let win: BrowserWindow | null = null;
export const windowEvents = new EventEmitter<{ opened: []; closed: [] }>();

/** With no window open, everything else on the PC goes first. */
export function lowerPriority(low: boolean): void {
  try { os.setPriority(low ? os.constants.priority.PRIORITY_BELOW_NORMAL : os.constants.priority.PRIORITY_NORMAL); } catch { /* not essential */ }
}

export function createWindow(page?: string): void {
  lowerPriority(false);
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 640, minHeight: 480, show: false,
    title: 'Game Saver', icon: resource('icon.ico'), backgroundColor: '#14181f',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => { win?.show(); });
  // Closing really closes the window, which frees most of the memory. The tray reopens it in a moment.
  win.on('closed', () => { win = null; lowerPriority(!state.quitting); windowEvents.emit('closed'); });
  win.loadFile(PAGE, page ? { hash: page } : {});
}

/** page: optional, e.g. 'settings' */
export function openWindow(page?: string): void {
  if (!app.isReady()) return;
  windowEvents.emit('opened');
  if (!win || win.isDestroyed()) { createWindow(page); return; }
  if (page) send('go', page);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

export function showWindow(): void { openWindow(); } // event handlers pass arguments that are not a page

export const send = <K extends keyof Messages>(channel: K, data?: Messages[K]) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

/** Dialogs belong to the window, which may have been closed in the meantime. */
export function openedWindow(): BrowserWindow {
  if (!win || win.isDestroyed()) throw new Error('The window was closed.');
  return win;
}

export const hasWindow = () => win !== null;
/** True when a message really comes from our window. */
export const isOurs = (sender: Electron.WebContents) => win !== null && !win.isDestroyed() && sender === win.webContents;
