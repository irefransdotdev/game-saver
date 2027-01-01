// What the parts of the running app share.
import type { Progress } from '../shared/types.ts';
import type { loadLastView } from './data/cache.ts';
import type { Engine } from './engine/engine.ts';
import type { Updates } from './system/updates.ts';

interface State {
  /** Created first thing at startup, before anything uses it. */
  engine: Engine;
  /** Created right after the engine. */
  updates: Updates;
  /** True once the first check of the library is done. */
  ready: boolean;
  quitting: boolean;
  startError: string | null;
  /** The last automatic backup that failed, until the user has seen it. */
  lastError: string | null;
  progress: Progress | null;
  /** What was shown last time, used until the first check is done. */
  last: ReturnType<typeof loadLastView>;
  starting?: Promise<void>;
}

export const state = { ready: false, quitting: false, startError: null, lastError: null, progress: null, last: null } as Partial<State> as State;
