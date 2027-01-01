// Progress bars, and the screen shown while starting.
import type { Progress } from '../../shared/types.ts';
import { h } from '../dom.ts';
import { progressText, unfinished } from '../format.ts';
import { ui } from '../state.ts';

/** Without a total, the bar just moves to show that work is going on. */
export const progressBar = (p: Progress) => h('progress', { ...(p.total ? { max: p.total, value: p.done } : {}), 'aria-label': progressText(p) });

export function startScreen(): HTMLElement {
  const p: Progress = unfinished(ui.progress) ?? { action: 'scan', step: 'library', done: 0, total: null };
  return h('div', { class: 'empty start' }, h('h2', {}, 'Getting Game Saver ready'), h('p', { class: 'num' }, progressText(p)), progressBar(p));
}
