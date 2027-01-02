// Draws the window again whenever something changes.
import { errorMessage } from '../shared/errors.ts';
import { startScreen } from './components/progress.ts';
import { renderNav } from './components/sidebar.ts';
import { renderStatus } from './components/status-bar.ts';
import { $, dialog, h, scroller } from './dom.ts';
import { unfinished } from './format.ts';
import { gamePage } from './pages/game.ts';
import { listPage, updateBatch, updateRow } from './pages/list.ts';
import { settingsPage, updateCheck } from './pages/settings.ts';
import { go, onRender, pageNamed, refresh, saver, startError, toast, ui } from './state.ts';
import { trashPage } from './pages/trash.ts';

function render(): void {
  // Rebuilding the page must not steal keyboard focus or the text cursor.
  const focused = document.activeElement;
  const active = focused instanceof HTMLElement ? focused.dataset.key : undefined;
  const caret = active === 'search' && focused instanceof HTMLInputElement ? focused.selectionStart : null;
  document.body.classList.toggle('starting', !ui.view?.ready); // only the progress, or why it could not start
  renderStatus();
  if (!ui.view?.ready) {
    $('main').replaceChildren(startError()
      ? h('div', { class: 'empty' }, h('h2', {}, 'Game Saver could not start'), h('p', {}, startError()), h('button', { onclick: () => { ui.view = null; render(); saver.call('retry').catch((e) => toast(errorMessage(e), true)); } }, 'Try again'))
      : startScreen());
    return;
  }
  renderNav();
  const top = scroller().scrollTop;
  const content = ui.page === 'settings' ? settingsPage() : ui.page === 'game' ? gamePage() : ui.page === 'trash' ? trashPage() : listPage();
  $('main').replaceChildren(...content.flat().filter((c) => c !== null && c !== undefined && c !== false));
  scroller().scrollTop = top;
  if (active) {
    const el = document.querySelector<HTMLInputElement | HTMLButtonElement>(`[data-key="${CSS.escape(active)}"]`);
    if (el && !el.disabled) { el.focus({ preventScroll: true }); if (caret !== null && el instanceof HTMLInputElement) el.setSelectionRange(caret, caret); }
    else if (!dialog.open) scroller().focus({ preventScroll: true });
  }
}

// Many changes can arrive at once (backing up every game), so refreshes are grouped.
let pending: number | undefined;
saver.on('changed', () => { clearTimeout(pending); pending = setTimeout(refresh, 60); });
let pendingRow: number | undefined;
/** The game being worked on, as its row and page show it. */
const shownWork = () => (ui.progress && ['backup', 'restore', 'find'].includes(ui.progress.action) && 'appid' in ui.progress ? `${ui.progress.action}-${ui.progress.appid}` : null);
saver.on('progress', (p) => {
  const before = shownWork();
  if (p.action === 'backup' && !p.count && p.done === p.total && ui.progress?.action !== 'scan' && ui.progress?.appid !== p.appid) return; // the next game has begun already
  ui.progress = unfinished(p);
  if (!ui.view?.ready) { if (!startError()) render(); return; }
  renderStatus();
  updateBatch();
  updateCheck(p);
  if (p.action === 'scan' || ui.page === 'settings') return;
  if (before === shownWork() && (p.appid === undefined || updateRow(p.appid))) return;
  clearTimeout(pendingRow); // the next game has started
  pendingRow = setTimeout(render, 60);
});
saver.on('update', (u) => {
  if (!ui.view?.ready) return;
  ui.view.update = u;
  if (ui.page === 'settings' && !document.activeElement?.matches('[type=number], select:open')) render(); else renderStatus();
});
saver.on('go', (name) => {
  const { page, appid } = pageNamed(name);
  if (ui.view?.ready && !dialog.open) go(page, appid); else Object.assign(ui, { page, appid });
});
saver.on('saves-missing', ({ name }) => toast(`${name}: saves are missing`, true));
saver.on('auto-backup', (r) => { // the overlay says how it went
  if (r.status === 'failed') { ui.progress = null; refresh(); }
});
// Keeps "5 min ago" honest, and notices an unplugged backup drive.
const look = () => { if (ui.view?.ready && !dialog.open && !document.activeElement?.matches('[type=number], select:open')) refresh(); };
setInterval(look, 60000);
window.addEventListener('focus', look);

onRender(render);
render();
refresh();
