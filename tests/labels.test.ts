import assert from 'node:assert/strict';
import test from 'node:test';
import { backupAllLabel, latestBackup } from '../src/shared/labels.ts';
import type { GameStatus } from '../src/shared/types.ts';

const label = (...all: GameStatus['status'][]) => backupAllLabel(all.map((status) => ({ status })));

test('labels: the back up button counts only games that need it', () => {
  assert.deepEqual(label('never', 'changed', 'ok', 'none'), { count: 2, text: 'Back up 2 games' });
  assert.deepEqual(label('changed', 'ok'), { count: 1, text: 'Back up 1 game' });
  assert.deepEqual(label('ok', 'none'), { count: 0, text: 'Saves up to date' });
  assert.deepEqual(label('none'), { count: 0, text: 'No saves to back up' });
});

test('labels: the latest backup is the newest good one that is your own', () => {
  const own = { reason: 'auto' as const }, shared = { reason: 'imported' as const }, bad = { reason: 'manual' as const, damaged: true }, safety = { reason: 'pre-restore' as const };
  assert.equal(latestBackup([shared, bad, own, safety]), own);
  assert.equal(latestBackup([safety, own]), safety);
  assert.equal(latestBackup([shared, bad]), undefined);
});
