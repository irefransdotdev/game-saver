// Making one file of a backup to send to someone.
import { errorMessage } from '../../shared/errors.ts';
import type { Account, BackupInfo, GameView } from '../../shared/types.ts';
import { dialog, h, options } from '../dom.ts';
import { date, person } from '../format.ts';
import { run, saver, toast } from '../state.ts';

export async function openShare(g: GameView, b: BackupInfo): Promise<void> {
  let sources: Account[];
  try { ({ sources } = await saver.call('backupAccounts', g.appid, b.id)); } catch (e) { toast(errorMessage(e), true); return; }
  const source = sources.length > 1 ? h('select', { id: 'share-from', 'aria-label': 'Whose saves to share' }, options(sources.map((s): [number, string] => [s.id, person(s)]), sources[0].id)) : null;
  const save = h('button', { class: 'primary', type: 'button', onclick: () => {
    const account = source ? Number(source.value) : undefined;
    dialog.close();
    run(`game-${g.appid}`, 'Sharing', async () => { const name = await saver.call('share', g.appid, b.id, account); if (name) toast(`${name} is ready to send`); });
  } }, 'Save file');
  dialog.replaceChildren(
    h('h2', { id: 'dialog-title' }, `Share ${g.name}`),
    h('p', { class: 'dim' }, `Backup from ${date(b.createdAt)}`),
    source || '',
    h('ul', {},
      h('li', {}, 'This makes one file you can send to anyone. They open it with Import save in Game Saver.'),
      h('li', {}, 'They need to own the game. Some games only accept saves from the original account.'),
      h('li', {}, `The file contains the save${sources.length ? ' and its Steam account ID. It does not contain your account name or password.' : '.'}`)),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), save));
  dialog.showModal();
}
