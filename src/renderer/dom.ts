// Building the page without a framework.
import { ICONS } from './icons.ts';
import type { IconName } from './icons.ts';

export type Child = Node | string | false | null | undefined;
export type Children = (Child | Child[])[];

export interface Props {
  onclick?: () => void;
  onchange?: (e: Event) => void;
  oninput?: (e: Event) => void;
  [name: string]: unknown;
}
/** Parts of index.html that are always there. */
export const $ = (id: string) => document.getElementById(id) as HTMLElement;
/** What scrolls: only the list of games on its page, so its buttons stay in reach, or else the whole page. */
export const scroller = () => document.querySelector<HTMLElement>('#main > .scroll') ?? $('main');
export const dialog = $('dialog') as HTMLDialogElement;
export const inputOf = (e: Event) => e.target as HTMLInputElement;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Children): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (['checked', 'disabled', 'hidden', 'value', 'selected'].includes(k)) Object.assign(el, { [k]: v });
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', name === 'github' ? 'icon filled' : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
/** The page is redrawn while things run, so an animation picks up where the old element was. */
export function startedAgo<T extends HTMLElement | SVGElement>(el: T, ms: number): T { el.style.animationDelay = `-${Math.round(ms)}ms`; return el; }
export function spinner(name: 'working' | 'rescan' = 'working'): SVGSVGElement {
  const svg = startedAgo(icon(name), Date.now() % 900); // one turn takes 900 ms in style.css
  svg.classList.add('spin');
  return svg;
}
export const field = (label: string, control: HTMLElement) => h('div', {}, h('label', { for: control.id }, label), control);
/** A dropdown whose options can hold tags. The closed one shows a copy of the chosen option. */
export const richSelect = (props: Props, list: HTMLOptionElement[]) => h('select', { ...props, class: 'rich' }, h('button', { type: 'button' }, document.createElement('selectedcontent')), list);
export const options = (list: [value: string | number, label: string][], chosen: string | number) => list.map(([value, label]) => h('option', { value, selected: String(value) === String(chosen) }, label));
