// What the window knows, and the few ways it changes.
import type { ReadyView, Saver, StartingView } from '../shared/api.ts';
import { errorMessage } from '../shared/errors.ts';
import type { Progress } from '../shared/types.ts';
import { $, h } from './dom.ts';
import { unfinished } from './format.ts';

declare global { interface Window { saver: Saver } }
export const { saver } = window;
export type FilterId = 'all' | 'installed' | 'uninstalled' | 'ok' | 'needs' | 'none';
export type Page = FilterId | 'game' | 'settings';

export interface Ui {
  view: ReadyView | StartingView | null;
  page: Page;
  appid: number | null;
  query: string;
  /** What is running, by key, with the label its button shows. */
  busy: Map<string, string>;
  progress: Progress | null;
  cacheBytes?: number;
}
export const ui: Ui = { view: null, page: location.hash === '#settings' ? 'settings' : 'all', appid: null, query: '', busy: new Map(), progress: null };

/** The list being shown. Only for code that runs once there is one. */
export function current(): ReadyView {
  if (!ui.view?.ready) throw new Error('Still starting up. Try again in a moment.');
  return ui.view;
}
export const startError = () => (ui.view && !ui.view.ready ? ui.view.error : null);

export function toast(message: string, error = false): void {
  const el = h('div', { class: `toast${error ? ' error' : ''}` }, message);
  $('toasts').append(el);
  setTimeout(() => el.remove(), error ? 9000 : 4500);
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

export async function refresh(): Promise<void> {
  try {
    ui.view = await saver.call('view');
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
  $('main').scrollTop = 0;
  if (page === 'settings') measureCache();
}
