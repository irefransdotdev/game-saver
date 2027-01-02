import { $, h, icon } from '../dom.ts';
import { FILTERS } from '../filters.ts';
import { current, go, ui } from '../state.ts';
import type { FilterId } from '../state.ts';

export function renderNav(): void {
  const item = (id: FilterId | 'trash' | 'settings', label: string, count?: number | string) => h('button', { 'data-key': `nav-${id}`, 'aria-current': ui.page === id && 'page', onclick: () => go(id) }, icon(id === 'all' ? 'games' : id), h('span', { class: 'label' }, label), count !== undefined && h('span', { class: 'num' }, String(count)));
  const { away } = current(), unknown = (id: string, n: number) => (away && ['ok', 'needs', 'trash'].includes(id) ? '\u2013' : n); // not 0, as if the backups were gone
  const group = (title: string, filters: typeof FILTERS) => [h('h2', { class: 'group' }, title), ...filters.map(([id, , test, short]) => item(id, short, unknown(id, current().games.filter(test).length)))];
  $('nav').replaceChildren(...group('Games', FILTERS.slice(0, 3)), ...group('Backup', FILTERS.slice(3)),
    h('div', { class: 'gap' }), item('trash', 'Trash', unknown('trash', (current().trash ?? []).length)), item('settings', 'Settings'));
}
