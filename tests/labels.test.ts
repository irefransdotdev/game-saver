import assert from 'node:assert/strict';
import test from 'node:test';
import { backupAllLabel, backupToRestore, latestBackup } from '../src/shared/labels.ts';
import type { BackupInfo, GameStatus } from '../src/shared/types.ts';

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

test('labels: a backup is offered when an installed game has no saves, or when they were gone as it closed', () => {
  const own: BackupInfo = { id: 'a', createdAt: 1, reason: 'auto', pinned: false, bytes: 1, files: 1, damaged: false };
  const game = { status: 'none' as const, missing: false, installed: true, running: false, backups: [own] };
  assert.deepEqual(backupToRestore(game), { backup: own, why: 'empty' });
  assert.deepEqual(backupToRestore({ ...game, missing: true }), { backup: own, why: 'gone' });
  for (const quiet of [{ installed: false }, { running: true }, { status: 'ok' as const }, { backups: [] }, { backups: [{ ...own, damaged: true }] }, { backups: [{ ...own, reason: 'imported' as const }] }]) {
    assert.equal(backupToRestore({ ...game, ...quiet }), null);
  }
});
