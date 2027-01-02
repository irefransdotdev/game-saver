import { backupAllLabel } from '../../shared/labels.ts';
import type { GameView } from '../../shared/types.ts';
import { backupAll, importSave } from '../actions.ts';
import { AWAY, awayWarning, offWhileAway } from '../components/away.ts';
import { art, buttons, locateLink, summary, uninstalledTag, working } from '../components/game.ts';
import { spaceWarnings } from '../components/space.ts';
import { h, icon, inputOf, spinner, startedAgo } from '../dom.ts';
import type { Children } from '../dom.ts';
import { FILTERS } from '../filters.ts';
import { batchText } from '../format.ts';
import { current, finishedAgo, go, render, run, saver, ui } from '../state.ts';

export function gameRow(g: GameView): HTMLElement {
  const part = working(g.appid), done = finishedAgo(g.appid);
  const row = h('li', { class: `game${part !== null ? ' active' : done !== null ? ' finished' : ''}`, 'data-row': g.appid }, art(g),
    h('div', {},
      h('div', { class: 'title' }, h('button', { class: 'open', 'data-key': `open-${g.appid}`, onclick: () => go('game', g.appid) }, g.name), uninstalledTag(g)),
      summary(g), locateLink(g)),
    buttons(g), part !== null && h('div', { class: 'fill' }));
  if (part !== null) showPart(row, part);
  return done === null ? row : startedAgo(row, done);
}

const showPart = (row: HTMLElement, part: number) => { row.querySelector<HTMLElement>('.fill')?.style.setProperty('scale', `${part} 1`); };

/** Moves the bar of the game being worked on without redrawing the page. False when its row does not show one yet. */
export function updateRow(appid: number): boolean {
  const row = document.querySelector<HTMLElement>(`[data-row="${appid}"]`);
  if (!row) return true; // not in this list
  const part = working(appid);
  if (part !== null) showPart(row, part);
  return part === null || row.classList.contains('active');
}

/** Counts on the main button without redrawing the page, also when the game is not in this list. */
export function updateBatch(): void {
  const text = batchText(ui.progress), label = document.querySelector('[data-key=all] .num');
  if (text && label && ui.busy.has('all')) label.textContent = text;
}

export function listPage(): Children {
  const [page, title, test] = FILTERS.find(([id]) => id === ui.page) ?? FILTERS[0];
  const q = ui.query.trim().toLowerCase();
  const inFilter = current().games.filter((g) => test(g) || (page === 'needs' && finishedAgo(g.appid) !== null)); // finished games stay long enough to be seen
  const shown = inFilter.filter((g) => g.name.toLowerCase().includes(q));
  const empty = q ? ['No matches', `No game here matches "${ui.query.trim()}".`] : current().away && (page === 'ok' || page === 'needs') ? [AWAY, 'Games appear here again once your backups can be reached.'] : {
    all: ['No Steam games found', 'Install a game in Steam, then rescan.'], ok: ['Nothing backed up yet', 'Back up your games to protect every save at once.'],
    needs: ['Everything is backed up', 'Games appear here when their saves change.'], none: ['Saves found for every game', 'Games without a known save location would appear here.'],
    installed: ['No installed games', 'Install a game in Steam, then rescan.'],
    uninstalled: ['No uninstalled games', 'Games you uninstall stay here while they still have saves or backups.'],
  }[page];
  const all = backupAllLabel(current().games);
  const upToDate = !ui.busy.has('all') && !all.count && current().games.some((g) => g.status === 'ok'); // good news, so not a greyed-out button
  const occupied = current().games.some((g) => ui.busy.has(`game-${g.appid}`) || working(g.appid) !== null); // one game at a time, also for automatic backups
  return [
    h('div', { class: 'bar' },
      h('input', { type: 'search', placeholder: 'Search games', 'aria-label': `Search ${title}`, 'data-key': 'search', value: ui.query, oninput: (e) => { ui.query = inputOf(e).value; render(); } }),
      h('button', { class: 'push', 'data-key': 'import', ...offWhileAway(ui.busy.has('import')), onclick: importSave }, icon('import'), 'Import save'),
      h('button', { class: 'scan', 'data-key': 'rescan', disabled: ui.busy.has('scan'), onclick: () => run('scan', 'Scanning', () => saver.call('rescan')) }, ui.busy.has('scan') ? spinner('rescan') : icon('rescan'), ui.busy.get('scan') ?? 'Rescan'),
      h('button', { class: `all ${upToDate ? 'good' : 'primary'}`, 'data-key': 'all', ...offWhileAway(ui.busy.has('all') || occupied || !all.count), onclick: backupAll }, icon(ui.busy.has('all') || all.count || current().away ? 'save' : 'ok'), h('span', { class: 'num' }, ui.busy.has('all') ? batchText(ui.progress) ?? ui.busy.get('all') : all.text))),
    h('div', { class: 'scroll', tabindex: -1 },
      current().warnings.map((w) => h('p', { class: 'warning' }, w)),
      awayWarning() ?? spaceWarnings(),
      shown.length ? h('ul', { class: 'games', 'aria-label': title }, shown.map(gameRow)) : h('div', { class: 'empty' }, h('h2', {}, empty[0]), h('p', {}, empty[1]))),
  ];
}
