// Choosing a backup to restore, and confirming before anything is overwritten.
import { errorMessage } from '../../shared/errors.ts';
import { latestBackup, newerDamaged } from '../../shared/labels.ts';
import type { GameView, Move, RestorePreview } from '../../shared/types.ts';
import { backupTags, tag } from '../components/tag.ts';
import { dialog, field, h, options, richSelect } from '../dom.ts';
import { date, person, plural, size } from '../format.ts';
import { run, saver, toast } from '../state.ts';

const runningNow = (g: GameView) => `${g.name} is running. Go to its main menu first, or it may save over the restored one. `;

/** The game keeps its saves open, so Windows did not let them be replaced. */
function openSaveInUse(g: GameView, again: () => void): void {
  const text = 'Nothing was changed. Go to the main menu and try again, or close the game first.';
  if (dialog.open) { toast(`${g.name} is using this save. ${text}`, true); return; } // never replaces a window the user is in
  const retry = h('button', { class: 'primary', type: 'button', onclick: () => { dialog.close(); again(); } }, 'Try again');
  dialog.replaceChildren(h('h2', { id: 'dialog-title' }, `${g.name} is using this save`), h('p', {}, text),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Close'), retry));
  dialog.showModal();
  retry.focus();
}

export function openRestore(g: GameView, chosen?: string): void {
  const good = g.backups.filter((b) => !b.damaged); // a damaged one cannot be restored, so it is not offered
  chosen ??= (latestBackup(good) ?? good[0]).id;
  const info = h('div'), who = h('div');
  const restoreButton = h('button', { class: 'primary', type: 'button', disabled: true }, 'Restore');
  let request = 0, target: HTMLSelectElement | null = null, source: HTMLSelectElement | null = null, plan: RestorePreview | null = null;

  const move = (): Move | undefined => (target?.value && source ? { from: Number(source.value), to: Number(target.value) } : undefined);
  const fail = (e: unknown) => info.replaceChildren(h('p', { class: 'error' }, errorMessage(e)));

  async function pick(id: string): Promise<void> {
    const mine = ++request;
    restoreButton.disabled = true;
    target = source = null;
    who.replaceChildren();
    try {
      const { sources, targets, active } = await saver.call('backupAccounts', g.appid, id);
      if (mine !== request) return;
      if (sources.length) {
        // Someone else's save is almost always meant for the person signed in now.
        const shared = g.backups.find((b) => b.id === id)?.reason === 'imported';
        const start = shared && active && !sources.some((s) => s.id === active) ? active : '';
        source = h('select', { id: 'restore-from', onchange: preview }, options(sources.map((s): [number, string] => [s.id, person(s)]), sources[0].id));
        target = h('select', { id: 'restore-to', onchange: preview }, options([
          ['', sources.length === 1 ? `Same account as the backup: ${person(sources[0])}` : 'Same accounts as the backup'],
          ...targets.filter((a) => sources.length > 1 || a.id !== sources[0].id).map((a): [number, string] => [a.id, person(a) + (a.id === active ? ', signed in now' : '')]),
        ], start));
        who.replaceChildren(field('Restore for', target), h('div', { id: 'from-box' }, field('Use the saves of', source)));
      }
      await preview();
    } catch (e) { if (mine === request) fail(e); }
  }

  async function preview(): Promise<void> {
    const mine = ++request;
    restoreButton.disabled = true;
    const m = move();
    const box = document.getElementById('from-box');
    if (box) box.hidden = !m || !source || source.options.length < 2;
    try {
      const p = await saver.call('previewRestore', g.appid, select.value, m);
      if (mine !== request) return;
      if (p.identical) { info.replaceChildren(h('p', {}, 'Identical to your current saves.')); return; }
      const picked = g.backups.find((b) => b.id === select.value), newer = picked && newerDamaged(g.backups, picked);
      const moving = m && m.from !== m.to;
      info.replaceChildren(h('ul', {},
        newer && h('li', { class: 'caution' }, `This is not your newest backup. The one from ${date(newer.createdAt)} is damaged, so anything you played after ${date(picked.createdAt)} may be missing.`),
        h('li', {}, `${plural(p.files + p.registry, 'item')} will be restored. ${p.replaces ? `${plural(p.replaces, 'current file')} will be replaced.` : 'No current files will be replaced.'}`),
        p.playing && !p.replaces && h('li', { class: 'caution' }, runningNow(g)),
        p.replaces > 0 && h('li', {}, `Your current saves are ${p.currentIn === null ? 'backed up first' : 'already backed up'}, so you can undo this.`),
        moving && (p.ownerInside
          ? h('li', { class: 'caution' }, 'The original account is also written inside this save, so the game may refuse to load it.')
          : h('li', {}, 'Some games only accept saves from the original account. Start the game to check that it loads.')),
        p.steamCloud && h('li', {}, 'This game uses Steam Cloud. If Steam asks which save to keep, choose the local one.')));
      plan = p;
      restoreButton.disabled = false;
    } catch (e) { if (mine === request) fail(e); }
  }

  const select = richSelect({ id: 'restore-pick', onchange: () => pick(select.value) }, good.map((b) => h('option', { value: b.id, selected: b.id === chosen },
    h('span', { class: 'num' }, date(b.createdAt)), backupTags(g, b),
    h('span', { class: 'num dim end' }, size(b.bytes)))));
  function restore(): void {
    const id = select.value, m = move(), picked = good.find((b) => b.id === id), playing = plan?.playing;
    dialog.close();
    const start = (): void => { run(`game-${g.appid}`, 'Restoring', async () => {
      const r = await saver.call('restore', g.appid, id, m, playing);
      if (r === 'in use') { openSaveInUse(g, start); return; }
      const kept = r.kept ? `. What you had is kept as Previous.` : '';
      toast((r.active && picked ? `${g.name} now uses the backup from ${date(picked.createdAt)}` : `${g.name}: ${plural(r.restored, 'item')} restored`) + kept + (playing ? `${kept ? '' : '.'} Load your save in the game.` : ''));
    }); };
    start();
  }

  /** Second step, only when something would be overwritten. */
  function confirmOverwrite(p: RestorePreview): void {
    const keep = h('button', { type: 'button', onclick: () => dialog.close() }, 'Keep current save');
    const older = p.currentSavedAt > p.backupSavedAt, newer = () => tag('Newer');
    dialog.replaceChildren(
      h('h2', { id: 'dialog-title' }, 'Replace your current save?'),
      h('dl', { class: 'compare num' },
        h('dt', {}, 'You have now'), h('dd', {}, date(p.currentSavedAt), older && newer()),
        h('dt', {}, 'You will have'), h('dd', {}, date(p.backupSavedAt), p.backupSavedAt > p.currentSavedAt && newer())),
      h('p', { class: 'num' }, (p.playing || older) && h('span', { class: 'caution' }, p.playing ? runningNow(g) : 'You will go back to an older save. '),
        `To get your ${older ? 'current one' : 'current save'} back later, restore the backup `,
        ...(p.currentIn === null ? ['tagged', tag('Previous')] : [`from ${date(p.currentIn)}.`])),
      h('div', { class: 'actions' }, keep, h('button', { class: 'danger', type: 'button', id: 'overwrite', onclick: restore }, 'Replace with backup')));
    keep.focus(); // pressing Enter by habit must not overwrite anything
  }

  restoreButton.addEventListener('click', () => (plan?.replaces ? confirmOverwrite(plan) : restore()));
  const choose = [
    h('h2', { id: 'dialog-title' }, `Restore ${g.name}`),
    field('Backup to restore', select), who, info,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), restoreButton)];
  dialog.replaceChildren(...choose);
  dialog.showModal();
  pick(chosen);
}
