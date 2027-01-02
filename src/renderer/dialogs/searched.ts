// Shows where Game Saver looks for saves that are not in a known place, and what it reads there.
import { errorMessage } from '../../shared/errors.ts';
import type { SearchedFolders } from '../../shared/types.ts';
import { dialog, h } from '../dom.ts';
import { current, saver, toast } from '../state.ts';

export async function openSearched(): Promise<void> {
  let searched: SearchedFolders;
  try { searched = await saver.call('searchedFolders'); } catch (e) { toast(errorMessage(e), true); return; }
  const { folders, games, steam, home } = searched, { findByPlay, findByName } = current().settings;
  const place = (dir: string, about = '') => h('li', {}, h('span', { class: 'path' }, dir), about && h('span', { class: 'dim' }, about));
  const title = h('h2', { id: 'dialog-title', tabindex: -1 }, 'Folders searched');
  dialog.replaceChildren(title,
    h('p', {}, findByPlay || findByName ? 'Searched only for games without known saves.' : 'Both ways of searching are turned off, so these are not searched now.'),
    h('ul', { class: 'places' },
      folders.map((f) => place(f)),
      games.map((f) => place(f, "Only the game's own folder")),
      steam && place(steam, "Only the game's own folders")),
    h('p', { class: 'dim' }, `New folders in ${home} are searched too, and so are new ones ending in Save or Saves at the top of the drive the game is on.`),
    h('h3', {}, 'What it reads'),
    h('p', {}, 'File names, sizes and dates. For files that changed when you played, also the first 1 KB, to tell saves from other files. For Unity games, also whether the game has an entry in the Windows registry. Nothing leaves your PC.'),
    h('h3', {}, 'Never searched this way'),
    h('p', {}, 'Your backups, Desktop, Downloads, Pictures, Videos, Music and OneDrive, unless Windows keeps your Documents in OneDrive.'),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Close')));
  dialog.showModal();
  title.focus(); // not the button at the end, which would scroll past the list
}
