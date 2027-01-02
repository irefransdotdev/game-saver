// The small window in a corner of the screen that shows the backup after a game closes. It never takes the keyboard.
import { BrowserWindow, screen } from 'electron';
import { once } from 'node:events';
import type { OverlayAction, OverlayCard } from '../shared/api.ts';
import type { AutoBackupResult, GameRef } from '../shared/types.ts';
import { errorMessage } from '../shared/errors.ts';
import { locateSaves } from './folders.ts';
import { OVERLAY_PAGE, PRELOAD } from './paths.ts';
import { state } from './state.ts';
import { notify } from './tray.ts';
import { openedWindow, openWindow } from './window.ts';

const WIDTH = 304;
/** In milliseconds. The others stay until they are closed. */
const HIDE_AFTER: Partial<Record<OverlayCard['status'], number>> = { created: 5000, unchanged: 5000, none: 10_000, suggested: 10_000, sample: 3000 };
let win: BrowserWindow | null = null;
/** One per game, by app ID, so a failed backup stays when another game closes. */
const cards = new Map<number, OverlayCard>();
const timers = new Map<number, NodeJS.Timeout>();

const isAway = (c: OverlayCard) => c.status === 'drive' || c.status === 'folder';
export const isOverlay = (sender: Electron.WebContents) => win !== null && !win.isDestroyed() && sender === win.webContents;

const send = () => { if (win && !win.isDestroyed()) win.webContents.send('overlay', { cards: [...cards.values()], left: state.engine.settings.cardCorner.endsWith('left') }); };

function createOverlay(): void {
  const made = win = new BrowserWindow({
    width: WIDTH, height: 1, show: false, frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false,
    focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, title: 'Game Saver backup',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  made.setAlwaysOnTop(true, 'screen-saver'); // also above the taskbar and games without a window border
  made.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  made.webContents.on('will-navigate', (e) => e.preventDefault());
  made.webContents.on('did-finish-load', send);
  made.on('closed', () => { if (win === made) win = null; });
  made.loadFile(OVERLAY_PAGE).catch(() => {}); // closed before it was ready
}

function drop(appid: number): void {
  clearTimeout(timers.get(appid));
  timers.delete(appid);
  if (!cards.delete(appid)) return;
  if (cards.size) send(); else win?.destroy(); // gives the memory back
}

function put(card: OverlayCard): void {
  if (state.quitting) return;
  clearTimeout(timers.get(card.appid));
  timers.delete(card.appid);
  cards.set(card.appid, card);
  const hide = HIDE_AFTER[card.status];
  if (hide) timers.set(card.appid, setTimeout(drop, hide, card.appid));
  if (win && !win.isDestroyed()) send(); else createOverlay();
}

/** A game without known saves shows nothing yet, as it may still have none afterwards. */
export function overlayStarted({ appid, name }: GameRef): void {
  if (state.engine.away || state.engine.games.get(appid)?.status === 'none') drop(appid);
  else put({ appid, name, status: 'busy' });
}

export function overlayFinished({ appid, name, status }: AutoBackupResult): void {
  if (status === 'empty') {
    drop(appid);
    const ask = state.engine.askAboutNoSaves(appid);
    if (ask) put({ appid, name, status: ask });
  } else put({ appid, name, status: status === 'away' ? state.engine.away ?? 'drive' : status });
}

/** Shows where the cards are now. Cards that are already there just move. */
export function overlaySample(): void {
  drop(0); // so it slides in again
  if (cards.size) send(); else put({ appid: 0, name: 'Game Saver', status: 'sample' });
}

/** The games that were waiting for the backup drive are backed up now. */
export function overlayBack(): void { for (const c of [...cards.values()]) if (isAway(c)) drop(c.appid); }

/** The folder picker belongs to the main window, so that opens first, on the game's page. */
async function locate(appid: number): Promise<void> {
  openWindow(`game-${appid}`);
  const main = openedWindow();
  if (!main.isVisible()) await once(main, 'show');
  await locateSaves(appid);
}

/** What the overlay's own buttons ask for. */
export function overlayAction(a: OverlayAction): void {
  if (a.do === 'size') {
    if (!win || win.isDestroyed() || !Number.isFinite(a.height)) return;
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea, tall = Math.min(height, Math.max(1, Math.ceil(a.height)));
    const corner = state.engine.settings.cardCorner; // the work area leaves the taskbar free
    win.setBounds({ x: corner.endsWith('left') ? x : x + width - WIDTH, y: corner.startsWith('top') ? y : y + height - tall, width: WIDTH, height: tall });
    if (!win.isVisible()) win.showInactive();
    return;
  }
  const card = cards.get(a.appid);
  if (!card) return;
  if (a.do === 'close') { drop(a.appid); return; }
  if (a.do === 'retry') { if (card.status === 'failed') void state.engine.autoBackup(card.appid).catch(() => drop(card.appid)); return; }
  if (card.status !== 'busy') drop(card.appid);
  if (card.status === 'sample') return;
  if (a.do === 'locate') { locate(card.appid).catch((e) => notify('Game Saver', errorMessage(e), 'error')); return; }
  openWindow(isAway(card) ? 'all' : `game-${card.appid}`);
}
