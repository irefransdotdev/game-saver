import assert from 'node:assert/strict';
import test from 'node:test';
import { backupAllLabel } from '../src/shared/labels.ts';
import type { GameStatus } from '../src/shared/types.ts';

const label = (...all: GameStatus['status'][]) => backupAllLabel(all.map((status) => ({ status })));

test('labels: the back up button counts only games that need it', () => {
  assert.deepEqual(label('never', 'changed', 'ok', 'none'), { count: 2, text: 'Back up 2 games' });
  assert.deepEqual(label('changed', 'ok'), { count: 1, text: 'Back up 1 game' });
  assert.deepEqual(label('ok', 'none'), { count: 0, text: 'Saves up to date' });
  assert.deepEqual(label('none'), { count: 0, text: 'No saves to back up' });
});
