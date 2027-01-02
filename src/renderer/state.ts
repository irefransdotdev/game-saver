// What the window knows, and the few ways it changes.
import type { ReadyView, Saver, StartingView } from '../shared/api.ts';
import { errorMessage } from '../shared/errors.ts';
import type { Progress } from '../shared/types.ts';
import { $, h, scroller } from './dom.ts';
import { unfinished } from './format.ts';

declare global { interface Window { saver: Saver } }
export const { saver } = window;
export type FilterId = 'all' | 'installed' | 'uninstalled' | 'ok' | 'needs' | 'none';
export type Page = FilterId | 'game' | 'trash' | 'settings';

export interface Ui {
  view: ReadyView | StartingView | null;
  page: Page;
  appid: number | null;
  query: string;
  /** What is running, by key, with the label its button shows. */
  busy: Map<string, string>;
  progress: Progress | null;
  cacheBytes?: number;
  /** When games were last seen to get a new backup, by app ID, for the short "Done". */
  finished: Map<number, number>;
}
/** A page the app asked for by name, e.g. 'settings' or 'game-500'. */
export function pageNamed(name: string): { page: Page; appid: number | null } {
  const game = /^game-(\d+)$/.exec(name);
  return game ? { page: 'game', appid: Number(game[1]) } : { page: (name || 'all') as Page, appid: null };
}
export const ui: Ui = { view: null, ...pageNamed(location.hash.slice(1)), query: '', busy: new Map(), progress: null, finished: new Map() };

/** The list being shown. Only for code that runs once there is one. */
export function current(): ReadyView {
  if (!ui.view?.ready) throw new Error('Still starting up. Try again in a moment.');
  return ui.view;
}
export const startError = () => (ui.view && !ui.view.ready ? ui.view.error : null);

/** action: a link in the message, which then stays longer. */
export function toast(message: string, error = false, action?: { label: string; onclick: () => void }): void {
  const el = h('div', { class: `toast${error ? ' error' : ''}` }, message,
    action && h('button', { class: 'link', onclick: () => { el.remove(); action.onclick(); } }, action.label));
  $('toasts').append(el);
  setTimeout(() => el.remove(), error || action ? 9000 : 4500);
}

let draw = () => {};
/** The page that redraws itself registers here, so this file does not depend on any page. */
export const onRender = (fn: () => void) => { draw = fn; };
export const render = () => draw();

/** Runs an action once at a time per key, showing failures as a message. */
export async function run(key: string, label: string, fn: () => Promise<unknown>): Promise<void> {
  if (ui.busy.has(key)) return;
  ui.busy.set(key, label);
  render();
  try { await fn(); } catch (e) { toast(errorMessage(e), true); }
  finally { ui.busy.delete(key); ui.progress = null; await refresh(); }
}

const SHOW_DONE = 1600;
/** Milliseconds since this game's backup finished, or null once that is old news. */
export function finishedAgo(appid: number): number | null {
  const ms = Date.now() - (ui.finished.get(appid) ?? 0);
  return ms < SHOW_DONE ? ms : null;
}
function noteFinished(before: Ui['view'], after: ReadyView | StartingView): void {
  if (!before?.ready || before.refreshing || !after.ready || before.away || after.away) return; // backups that return are not new
  const newest = (v: ReadyView) => new Map(v.games.map((g) => [g.appid, g.backups.find((b) => b.reason === 'manual' || b.reason === 'auto')?.id]));
  const old = newest(before);
  const done = [...newest(after)].filter(([appid, id]) => id !== undefined && old.has(appid) && old.get(appid) !== id && after.games.some((g) => g.appid === appid && g.status === 'ok'));
  if (!done.length) return;
  for (const [appid] of done) ui.finished.set(appid, Date.now());
  setTimeout(() => { if (ui.page !== 'settings') render(); }, SHOW_DONE + 20);
}

export async function refresh(): Promise<void> {
  try {
    const view = await saver.call('view');
    noteFinished(ui.view, view);
    ui.view = view;
    if (!ui.view.ready || ui.view.refreshing) ui.progress = unfinished(ui.view.progress);
  } catch (e) { toast(errorMessage(e), true); }
  render();
  if (ui.page === 'settings' && ui.cacheBytes === undefined && ui.view?.ready) measureCache();
}

export async function measureCache(): Promise<void> {
  try { ui.cacheBytes = await saver.call('cacheSize'); render(); } catch { /* the size is only a hint */ }
}

export function go(page: Page, appid: number | null = null): void {
  ui.page = page; ui.appid = appid;
  render();
  scroller().scrollTop = 0;
  if (page === 'settings') measureCache();
}
