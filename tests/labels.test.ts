import assert from 'node:assert/strict';
import test from 'node:test';
import { backupAllLabel, backupToRestore, checkedText, latestBackup, newerDamaged, newestDamaged, recency } from '../src/shared/labels.ts';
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
  assert.equal(latestBackup([safety, own]), own); // kept before a restore, so not the latest
  assert.equal(latestBackup([safety, bad, own]), safety); // but it is the newest good one
  assert.equal(latestBackup([safety]), safety);
  assert.deepEqual([newestDamaged([safety, bad, own]), newestDamaged([bad, own]), newestDamaged([{ ...safety, damaged: true }, own])], [false, true, false]);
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

test('labels: checking a game again says whether it is fixed', () => {
  const text = (checked: number, bad: number, before: number, unreadable = 0) => checkedText('A', { checked, unreadable, damaged: Array.from({ length: bad }, (_, i) => ({ appid: 1, name: 'A', id: String(i), createdAt: 1 })) }, before);
  assert.equal(text(3, 0, 1), 'All 3 backups of A are fine');
  assert.equal(text(1, 0, 1), 'The backup of A is fine');
  assert.equal(text(3, 1, 1), '1 backup of A is still damaged');
  assert.equal(text(3, 2, 1), '2 backups of A are damaged');
  assert.equal(text(2, 0, 1, 1), '1 backup of A could not be checked');
});

test('labels: an older backup is never called the latest', () => {
  const b = (createdAt: number, more: Partial<BackupInfo> = {}): BackupInfo => ({ id: String(createdAt), createdAt, reason: 'auto', pinned: false, bytes: 1, files: 1, damaged: false, ...more });
  const say = (...all: BackupInfo[]) => all.map((x) => recency(all, x));
  assert.deepEqual(say(b(3), b(2), b(1)), ['latest', null, null]);
  assert.deepEqual(say(b(3, { damaged: true }), b(2, { damaged: true }), b(1)), ['latest', null, 'last good']);
  assert.deepEqual(say(b(3, { reason: 'imported' }), b(2), b(1, { damaged: true })), [null, 'latest', null]);
  assert.deepEqual(say(b(1, { damaged: true })), ['latest']);
  const all = [b(4, { reason: 'imported' }), b(3, { damaged: true }), b(2), b(1, { reason: 'imported' })];
  assert.equal(newestDamaged(all), true);
  assert.deepEqual(all.map((x) => newerDamaged(all, x)), [null, null, all[1], null]);
  assert.equal(newerDamaged([b(2), b(1)], b(1)), null);
});
