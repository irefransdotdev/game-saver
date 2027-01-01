// The groups of games in the sidebar.
import { needsBackup } from '../shared/labels.ts';
import type { GameView } from '../shared/types.ts';
import type { FilterId } from './state.ts';

// id, page title, test, sidebar label (short, because the group heading gives the context)
export const FILTERS: [id: FilterId, title: string, test: (g: GameView) => boolean, label: string][] = [
  ['all', 'All games', () => true, 'All'],
  ['installed', 'Installed', (g) => g.installed, 'Installed'],
  ['uninstalled', 'Uninstalled', (g) => !g.installed, 'Uninstalled'],
  ['ok', 'Backed up', (g) => g.status === 'ok', 'Done'],
  ['needs', 'Needs backup', needsBackup, 'Needed'],
  ['none', 'No saves found', (g) => g.status === 'none', 'Not found'],
];
