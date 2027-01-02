import { h } from '../dom.ts';

/** A warning with something to do about it. The main button comes last; give others the class "quiet". */
export const warning = (text: string, ...buttons: HTMLElement[]) => h('div', { class: 'warning ask' }, h('span', {}, text), h('div', { class: 'actions' }, buttons));
