import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listSnapshots, listTrash } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { DRIVE_LOW_FRACTION, GAME_LIMIT_BYTES, canDelete, driveLow, gameToWarn, keptBecause, warnDrive } from '../src/shared/cleanup.ts';
import type { BackupInfo, ManifestGames } from '../src/shared/types.ts';
import { installGame, makeWorld, must, noRegistry, put, tree } from './helpers.ts';

const GB = 1024 ** 3;
const backup = (bytes: number, patch: Partial<BackupInfo> = {}): BackupInfo => ({ id: String(bytes), createdAt: 0, reason: 'auto', pinned: false, bytes, files: 1, damaged: false, ...patch });
const game = (appid: number, ...sizes: number[]) => ({ appid, backups: sizes.map((n) => backup(n)) });

test('space: the latest and pinned backups are kept, damaged ones may go', () => {
  const list = [backup(1, { damaged: true }), backup(2), backup(3, { pinned: true }), backup(4)];
  assert.deepEqual(list.map((b) => keptBecause(list, b)), [null, 'latest', 'pinned', null]);
  assert.equal(canDelete([backup(1), backup(2, { pinned: true })]), false);
  assert.equal(canDelete([]), false);
  assert.equal(canDelete([backup(1)]), false);
  assert.equal(canDelete([backup(1), backup(2)]), true);
  const good = [backup(1, { damaged: true }), backup(2)]; // the last good one is kept, not the damaged newest
  assert.deepEqual(good.map((b) => keptBecause(good, b)), [null, 'latest']);
});

test('space: one warning, for the biggest game over the limit that has something to delete', () => {
  assert.equal(gameToWarn([game(1, GAME_LIMIT_BYTES - 1, 1)]), null); // exactly the limit is not more than it
  assert.equal(gameToWarn([game(1, 9 * GB)]), null);                   // only the latest
  assert.equal(gameToWarn([{ appid: 1, backups: [backup(4 * GB), backup(4 * GB, { pinned: true })] }]), null);
  const games = [game(1, 3 * GB, 3 * GB), game(2, 4 * GB, 4 * GB), game(3, 20 * GB)];
  assert.equal(must(gameToWarn(games)).game.appid, 2);
  assert.equal(must(gameToWarn(games)).bytes, 8 * GB);
  assert.equal(must(gameToWarn(games, { 2: 8 * GB })).game.appid, 1);
});

test('space: a hidden game warning returns after growing by another 5 GB', () => {
  const hidden = { 1: 6 * GB };
  assert.equal(gameToWarn([game(1, 6 * GB, 5 * GB - 1)], hidden), null);
  assert.equal(must(gameToWarn([game(1, 6 * GB, 5 * GB)], hidden)).bytes, 11 * GB);
});

test('space: the drive warning needs a low drive, something to remove, and not being hidden', () => {
  assert.equal(driveLow(DRIVE_LOW_FRACTION * 1000 - 1, 1000), true);
  assert.equal(driveLow(DRIVE_LOW_FRACTION * 1000, 1000), false);
  assert.equal(driveLow(null, 1000), false);
  assert.equal(driveLow(0, null), false);
  const v = { freeBytes: 1, totalBytes: 1000, games: [game(1, 5)], trash: [] as unknown[], settings: {} };
  assert.equal(warnDrive(v), false);
  assert.equal(warnDrive({ ...v, trash: [1] }), true);
  assert.equal(warnDrive({ ...v, games: [game(1, 5, 6)] }), true);
  assert.equal(warnDrive({ ...v, trash: [1], settings: { hiddenDriveWarning: true } }), false);
  assert.equal(warnDrive({ ...v, trash: [1], freeBytes: 500 }), false);
});

async function setup(t: TestContext) {
  const w = await makeWorld(t);
  const g = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  const games: ManifestGames = { 500: [{ name: 'Test Game', primary: true, files: ['<winDocuments>/Test Game'], registry: [] }] };
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 10 }));
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set<number>(), registry: noRegistry };
  const engine = new Engine({ dataDir, sys, pollMs: 15 });
  t.after(async () => { engine.watcher.stop(); await engine.idle(); });
  await engine.init();
  const f = path.join(w.env.documents, 'Test Game', 'a.sav');
  for (let i = 1; i <= 4; i++) { await put(f, 'x'.repeat(i)); await engine.backup(500); }
  return { ...w, engine, dataDir, snaps: () => listSnapshots(w.backupDir, g), trashed: () => listTrash(w.backupDir) };
}

test('space: the engine refuses the latest, pinned and unknown ids, and then deletes nothing', async (t) => {
  const s = await setup(t);
  const [latest, second, third, oldest] = await s.snaps();
  await s.engine.pin(500, third.id, true);
  const before = await tree(s.backupDir);
  for (const ids of [[oldest.id, latest.id], [oldest.id, third.id], [oldest.id, 'nope'], []]) await assert.rejects(s.engine.deleteBackups(500, ids), /nothing was deleted/);
  await assert.rejects(s.engine.deleteBackups(999, [oldest.id]), /no longer in the list/);
  assert.deepEqual(await tree(s.backupDir), before);
  assert.deepEqual(await s.engine.deleteBackups(500, [second.id, oldest.id, oldest.id]), { deleted: 2, inUse: [] });
  assert.deepEqual((await s.snaps()).map((x) => x.id), [latest.id, third.id]);
  assert.equal((await s.trashed()).length, 2);
});

test('space: path traversal ids are refused everywhere', async (t) => {
  const s = await setup(t);
  const [latest, , , oldest] = await s.snaps();
  await s.engine.deleteBackups(500, [oldest.id]);
  const before = await tree(s.dir);
  for (const id of ['..', `..\\${latest.id}`, `../../Test Game [500]/${latest.id}`, latest.dir]) {
    await assert.rejects(s.engine.deleteBackups(500, [id]), /nothing was deleted/);
    await assert.rejects(s.engine.recoverBackup(500, id), /no longer in the Trash/);
    assert.equal((await s.engine.emptyTrash([{ appid: 500, id }])).deleted, 0);
  }
  assert.deepEqual(await tree(s.dir), before);
});

test('space: hiding is remembered, and updateSettings cannot set it', async (t) => {
  const s = await setup(t);
  await s.engine.hideWarning(500);
  await s.engine.hideWarning('drive');
  assert.deepEqual(s.engine.settings.hiddenGameWarnings, { 500: 10 });
  assert.equal(s.engine.settings.hiddenDriveWarning, true);
  await s.engine.updateSettings({ hiddenGameWarnings: { 500: 0 } });
  assert.deepEqual(s.engine.settings.hiddenGameWarnings, { 500: 10 });
  await assert.rejects(s.engine.hideWarning(999), /no longer in the list/);
  // The test drive may itself be low: the flag is cleared only when it has room.
  const v = await s.engine.view();
  await s.engine.idle();
  assert.equal(s.engine.settings.hiddenDriveWarning, driveLow(v.freeBytes, v.totalBytes));
});
