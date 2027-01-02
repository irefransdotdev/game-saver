// Windows does not move a folder that is open somewhere. Says so, and lets the user try again.
import { dialog, h } from '../dom.ts';
import { date, plural } from '../format.ts';
import { toast } from '../state.ts';

export function openInUse(name: string, backups: { createdAt: number }[], action: 'delete' | 'recover', again: () => void): void {
  const one = backups.length === 1, [it, is] = one ? ['it', 'is'] : ['them', 'are'];
  const text = `This usually means ${one ? 'its folder is' : 'their folders are'} open in File Explorer, or a file inside is open in another program.`;
  const title = `Could not ${action} ${one ? 'this backup' : plural(backups.length, 'backup')}`;
  if (dialog.open) { toast(`${title}. ${text}`, true); return; } // never replaces a window the user is in
  const retry = h('button', { class: 'primary', type: 'button', onclick: () => { dialog.close(); again(); } }, 'Try again');
  dialog.replaceChildren(
    h('h2', { id: 'dialog-title' }, title),
    h('ul', { class: 'num' }, backups.map((b) => h('li', {}, `${name}, ${date(b.createdAt)}`))),
    h('p', {}, text),
    h('p', { class: 'dim' }, `Close ${it} there, then try again. ${one ? 'It' : 'They'} ${is} still ${action === 'delete' ? 'in your list' : 'in the Trash'}.`),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), retry));
  dialog.showModal();
  retry.focus();
}
