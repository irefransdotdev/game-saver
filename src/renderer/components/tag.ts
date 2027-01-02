import { recency } from '../../shared/labels.ts';
import type { BackupInfo, GameView, TrashItem } from '../../shared/types.ts';
import { h } from '../dom.ts';
import type { Child } from '../dom.ts';
import { REASONS } from '../format.ts';

const HINTS: Record<string, string> = {
  Latest: 'Your newest backup',
  'Last good': 'Your newest backup that is not damaged',
  Active: 'This is the save you have now',
  Automatic: 'Made by auto backup',
  Previous: 'What you had before you restored another backup',
  'Shared with you': "Someone else's save that you imported",
  Pinned: 'Never removed automatically',
  Damaged: 'Some files are missing or changed, so it cannot be restored',
};

/** A small label that explains itself when the mouse rests on it. */
export const tag = (text: string, look = '', hint = HINTS[text]) => h('span', { class: `tag ${look}`.trim(), title: hint ?? false }, text);

/** Latest is green only when it is good, so an older one is never taken for it. */
function recencyTag(backups: BackupInfo[], b: BackupInfo): Child {
  const which = recency(backups, b);
  return which === 'latest' ? tag('Latest', b.damaged ? '' : 'latest') : which !== null && tag('Last good', 'lastgood');
}

/** Everything to know about a backup at a glance, in the same order everywhere. */
export const backupTags = (g: Pick<GameView, 'active' | 'backups'>, b: BackupInfo): Child[] => [
  recencyTag(g.backups, b), g.active === b.id && tag('Active', 'active'), ...otherTags(b), b.pinned && tag('Pinned'), b.damaged && tag('Damaged', 'bad')];

/** In the Trash, where being pinned no longer keeps it. */
export const trashTags = (b: TrashItem): Child[] => [...otherTags(b), b.pinned && tag('Pinned', '', 'It was pinned when you deleted it'), b.damaged && tag('Damaged', 'bad')];

const otherTags = ({ reason }: Pick<BackupInfo, 'reason'>): Child[] => [REASONS[reason] !== undefined && tag(REASONS[reason])];
