// Draws the cards that show the backup after a game closes.
import type { OverlayAction, OverlayCard } from '../shared/api.ts';
import { $, h, icon, spinner } from './dom.ts';
import { saver } from './state.ts';

const act = (a: OverlayAction) => { saver.call('overlay', a).catch(() => {}); }; // the card may be gone by now

const SAID: Record<OverlayCard['status'], string> = {
  busy: 'Backing up', created: 'Backed up', unchanged: 'Already backed up', failed: 'Backup failed',
  sample: 'Cards appear here', none: 'No saves found yet', suggested: 'Possible save folder found', drive: 'Backup drive not connected', folder: 'Backup folder not found',
};

function card({ appid, name, status }: OverlayCard): HTMLElement {
  const asks = status === 'failed' || status === 'none' || status === 'suggested' || status === 'drive' || status === 'folder';
  return h('div', { class: `card ${status}` },
    h('button', { class: 'show', title: 'Open Game Saver', onclick: () => act({ do: 'open', appid }) },
      h('img', { src: '../../resources/icon.png', alt: 'Game Saver' }),
      h('span', { class: 'text' }, h('strong', {}, name), h('span', { class: 'said' }, SAID[status])),
      !asks && h('span', { class: 'mark' }, status === 'busy' ? spinner() : icon('ok'))),
    asks && h('div', { class: 'choices' },
      h('button', { onclick: () => act({ do: 'close', appid }) }, 'Close'),
      status === 'failed' && h('button', { class: 'primary', onclick: () => act({ do: 'retry', appid }) }, 'Try again'),
      status === 'none' && h('button', { class: 'primary', onclick: () => act({ do: 'locate', appid }) }, 'Locate save'),
      status === 'suggested' && h('button', { class: 'primary', onclick: () => act({ do: 'open', appid }) }, 'Review')));
}

/** Only a game that was not there yet slides in. */
let known = new Set<number>();
saver.on('overlay', ({ cards, left }) => {
  $('overlay').classList.toggle('left', left);
  $('overlay').replaceChildren(...cards.map((c) => { const el = card(c); if (!known.has(c.appid)) el.classList.add('new'); return el; }));
  known = new Set(cards.map((c) => c.appid));
  act({ do: 'size', height: $('overlay').getBoundingClientRect().height });
});
