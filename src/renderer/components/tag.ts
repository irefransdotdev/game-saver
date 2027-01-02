import { recency } from '../../shared/labels.ts';
import type { BackupInfo } from '../../shared/types.ts';
import { h } from '../dom.ts';

/** Green only when the newest backup is good, so an older one is never taken for it. */
export function recencyTag(backups: BackupInfo[], b: BackupInfo): HTMLElement | null {
  const which = recency(backups, b);
  if (!which) return null;
  return which === 'latest' ? h('span', { class: `tag ${b.damaged ? '' : 'latest'}` }, 'Latest') : h('span', { class: 'tag lastgood' }, 'Last good');
}
