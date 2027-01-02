import { $, h, icon } from '../dom.ts';
import { FILTERS } from '../filters.ts';
import { current, go, ui } from '../state.ts';
import type { FilterId } from '../state.ts';

export function renderNav(): void {
  const item = (id: FilterId | 'trash' | 'settings', label: string, count?: number) => h('button', { 'data-key': `nav-${id}`, 'aria-current': ui.page === id && 'page', onclick: () => go(id) }, icon(id === 'all' ? 'games' : id), h('span', { class: 'label' }, label), count !== undefined && h('span', { class: 'num' }, String(count)));
  const group = (title: string, filters: typeof FILTERS) => [h('h2', { class: 'group' }, title), ...filters.map(([id, , test, short]) => item(id, short, current().games.filter(test).length))];
  $('nav').replaceChildren(...group('Games', FILTERS.slice(0, 3)), ...group('Backup', FILTERS.slice(3)),
    h('div', { class: 'gap' }), item('trash', 'Trash', (current().trash ?? []).length), item('settings', 'Settings'));
}
