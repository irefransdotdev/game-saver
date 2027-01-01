import type { GameView } from '../../shared/types.ts';
import { backupAll, importSave } from '../actions.ts';
import { art, buttons, locateLink, summary, uninstalledTag } from '../components/game.ts';
import { h, icon, inputOf } from '../dom.ts';
import type { Children } from '../dom.ts';
import { FILTERS } from '../filters.ts';
import { hasSaves } from '../format.ts';
import { current, go, render, run, saver, ui } from '../state.ts';

export function gameRow(g: GameView): HTMLElement {
  return h('li', { class: 'game' }, art(g),
    h('div', {},
      h('div', { class: 'title' }, h('button', { class: 'open', 'data-key': `open-${g.appid}`, onclick: () => go('game', g.appid) }, g.name), uninstalledTag(g)),
      summary(g), locateLink(g)),
    buttons(g));
}

export function listPage(): Children {
  const [page, title, test] = FILTERS.find(([id]) => id === ui.page) ?? FILTERS[0];
  const q = ui.query.trim().toLowerCase();
  const inFilter = current().games.filter(test);
  const shown = inFilter.filter((g) => g.name.toLowerCase().includes(q));
  const empty = q ? ['No matches', `No game here matches "${ui.query.trim()}".`] : {
    all: ['No Steam games found', 'Install a game in Steam, then rescan.'], ok: ['Nothing backed up yet', 'Click Back up all games to protect every save at once.'],
    needs: ['Everything is backed up', 'Games appear here when their saves change.'], none: ['Saves found for every game', 'Games without a known save location would appear here.'],
    installed: ['No installed games', 'Install a game in Steam, then rescan.'],
    uninstalled: ['No uninstalled games', 'Games you uninstall stay here while they still have saves or backups.'],
  }[page];
  return [
    h('div', { class: 'bar' },
      h('input', { type: 'search', placeholder: 'Search games', 'aria-label': `Search ${title}`, 'data-key': 'search', value: ui.query, oninput: (e) => { ui.query = inputOf(e).value; render(); } }),
      h('button', { class: 'push', 'data-key': 'import', disabled: ui.busy.has('import'), onclick: importSave }, icon('import'), ui.busy.get('import') ?? 'Import save'),
      h('button', { 'data-key': 'rescan', disabled: ui.busy.has('scan'), onclick: () => run('scan', 'Scanning', () => saver.call('rescan')) }, icon('rescan'), ui.busy.get('scan') ?? 'Rescan'),
      h('button', { class: 'primary', 'data-key': 'all', disabled: ui.busy.has('all') || !current().games.some(hasSaves), onclick: backupAll }, icon('save'), ui.busy.get('all') ?? 'Back up all games')),
    current().warnings.map((w) => h('p', { class: 'warning' }, w)),
    shown.length ? h('ul', { class: 'games', 'aria-label': title }, shown.map(gameRow)) : h('div', { class: 'empty' }, h('h2', {}, empty[0]), h('p', {}, empty[1])),
  ];
}
