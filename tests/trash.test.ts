import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listBackedUpGames, listSnapshots, listTrash, measureBackups } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { daysLeft } from '../src/shared/cleanup.ts';
import type { ManifestGames, SnapshotData } from '../src/shared/types.ts';
import { installGame, makeWorld, must, noRegistry, put, tree } from './helpers.ts';

const DAY = 86400000;

async function setup(t: TestContext, keep = 10) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  const games: ManifestGames = { 500: [{ name: 'Test Game', primary: true, files: ['<winDocuments>/Test Game'], registry: [] }] };
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep }));
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set<number>(), registry: noRegistry };
  const engine = new Engine({ dataDir, sys, pollMs: 15 });
  t.after(async () => { engine.watcher.stop(); await engine.idle(); });
  await engine.init();
  const saves = path.join(w.env.documents, 'Test Game');
  let n = 0;
  const play = async () => { await put(path.join(saves, 'a.sav'), 'x'.repeat(++n)); await engine.backup(500); };
  return { ...w, game, engine, saves, play, snaps: () => listSnapshots(w.backupDir, game), trashed: () => listTrash(w.backupDir), state: () => must(engine.games.get(500)) };
}

async function edit(dir: string, patch: Record<string, unknown>) {
  const json = path.join(dir, 'snapshot.json');
  await fs.writeFile(json, JSON.stringify({ ...JSON.parse(await fs.readFile(json, 'utf8')), ...patch }));
}

test('trash: delete and recover give identical files, and the current saves are not touched', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  const [, old] = await s.snaps();
  const files = await tree(path.join(old.dir, 'files')), current = await tree(s.saves);
  await s.engine.deleteBackups(500, [old.id]);
  const [gone] = await s.trashed();
  assert.equal(gone.dir, path.join(s.backupDir, 'Trash', 'Test Game [500]', old.id));
  assert.ok(Math.abs(must(gone.deletedAt) - Date.now()) < 60000);
  assert.deepEqual(await tree(path.join(gone.dir, 'files')), files);
  assert.equal(s.engine.trash.length, 1);
  assert.deepEqual(await s.engine.recoverBackup(500, old.id), { name: 'Test Game', pinned: false });
  const [, back] = await s.snaps();
  assert.equal(back.dir, old.dir);
  assert.deepEqual(await tree(path.join(back.dir, 'files')), files);
  assert.equal(back.deletedAt, undefined);
  assert.deepEqual(await tree(s.saves), current);
  assert.deepEqual(await s.trashed(), []);
  assert.equal(await fs.access(path.join(s.backupDir, 'Trash')).then(() => true, () => false), false);
});

test('trash: never counted as a game, a backup or a size', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  await s.engine.deleteBackups(500, [(await s.snaps())[1].id]);
  assert.deepEqual(await listBackedUpGames(s.backupDir), [{ appid: 500, name: 'Test Game' }]);
  assert.deepEqual(await measureBackups(s.backupDir), { games: 1, snapshots: 1, bytes: 2 });
  await s.engine.scan();
  assert.equal(s.engine.games.size, 1);
  assert.equal(s.state().backups.length, 1);
  assert.equal((await s.engine.view()).trash.length, 1);
});

test('trash: a date left by an interrupted delete keeps the backup normal', async (t) => {
  const s = await setup(t);
  await s.play();
  await edit((await s.snaps())[0].dir, { deletedAt: 1 });
  assert.equal(await s.engine.purgeTrash(), 0);
  await s.engine.scan();
  assert.equal(s.state().status, 'ok');
  assert.equal(s.state().backups.length, 1);
});

test('trash: a taken id gets a new one, both on the way in and on the way back', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  const [, old] = await s.snaps();
  const copy = path.join(s.dir, 'copy');
  await fs.cp(old.dir, copy, { recursive: true });
  await s.engine.deleteBackups(500, [old.id]);
  await fs.cp(copy, old.dir, { recursive: true }); // the same id again
  await s.engine.deleteBackups(500, [old.id]);
  assert.deepEqual((await s.trashed()).map((x) => x.id).sort(), [old.id, `${old.id}_2`]);
  await fs.cp(copy, old.dir, { recursive: true });
  await s.engine.recoverBackup(500, old.id);
  const live = await s.snaps();
  assert.equal(live.length, 3);
  assert.equal(new Set(live.map((x) => x.id)).size, 3); // the recovered one did not land on the one there
  assert.equal((await s.trashed()).length, 1);
});

test('trash: recovering brings back a game that had vanished from the list', async (t) => {
  const s = await setup(t);
  await s.play();
  const [snap] = await s.snaps();
  await edit(snap.dir, { reason: 'imported' }); // not a "latest backup", so it may be deleted
  await s.engine.deleteBackups(500, [snap.id]);
  await fs.rm(path.join(s.env.steamPath, 'steamapps'), { recursive: true });
  await fs.rm(s.saves, { recursive: true });
  await s.engine.scan();
  assert.equal(s.engine.games.has(500), false);
  await s.engine.recoverBackup(500, snap.id);
  assert.equal(s.state().backups.length, 1);
});

test('trash: recovering beyond the keep limit pins the backup, so the next prune leaves it', async (t) => {
  const s = await setup(t, 3);
  await s.play(); await s.play(); await s.play();
  const [, , oldest] = await s.snaps();
  await s.engine.deleteBackups(500, [oldest.id]);
  await s.play(); // three newer ones now
  assert.deepEqual(await s.engine.recoverBackup(500, oldest.id), { name: 'Test Game', pinned: true });
  await s.play();
  // Its old id may have been taken by a newer backup meanwhile, so it is found by its date.
  assert.equal(must((await s.snaps()).find((x) => x.createdAt === oldest.createdAt)).pinned, true);
});

test('trash: recovering the last one that fits is pinned too, and one with room is not', async (t) => {
  const s = await setup(t, 3);
  await s.play(); await s.play(); await s.play();
  const [, second, oldest] = await s.snaps();
  await s.engine.deleteBackups(500, [second.id, oldest.id]);
  assert.deepEqual(await s.engine.recoverBackup(500, second.id), { name: 'Test Game', pinned: false }); // one newer
  assert.deepEqual(await s.engine.recoverBackup(500, oldest.id), { name: 'Test Game', pinned: true });  // two newer: the next backup would remove it
  await s.play();
  assert.deepEqual([second.id, oldest.id].map((id) => s.state().backups.some((b) => b.id === id)), [true, true]);
});

test('trash: removed for good only after 30 days, and only with a date that can be read', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 6; i++) await s.play();
  const [, ...old] = await s.snaps();
  await s.engine.deleteBackups(500, old.map((x) => x.id));
  const now = Date.now();
  const dir = (i: number) => path.join(s.backupDir, 'Trash', 'Test Game [500]', old[i].id);
  await edit(dir(0), { deletedAt: now - 29 * DAY });
  await edit(dir(1), { deletedAt: now - 31 * DAY });
  await edit(dir(2), { deletedAt: undefined });
  await edit(dir(3), { deletedAt: 'last year' });
  await edit(dir(4), { deletedAt: now + 900 * DAY });
  assert.equal(await s.engine.purgeTrash(now), 1);
  assert.deepEqual((await s.trashed()).map((x) => x.id).sort(), [0, 2, 3, 4].map((i) => old[i].id).sort());
  const future: SnapshotData = JSON.parse(await fs.readFile(path.join(dir(4), 'snapshot.json'), 'utf8'));
  assert.equal(future.deletedAt, now); // counted from today
  assert.equal(daysLeft(now + 900 * DAY, now), 30);
  assert.equal(daysLeft(now - 29 * DAY, now), 1);
  assert.equal(await s.engine.purgeTrash(now + 31 * DAY), 2);
  assert.equal((await s.trashed()).length, 2);
  assert.equal((await s.snaps()).length, 1);
});

test('trash: links leading out of it are never followed', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  const [, old] = await s.snaps();
  await s.engine.deleteBackups(500, [old.id]);
  const outside = path.join(s.dir, 'Outside');
  await put(path.join(outside, 'x [500]', 'y', 'keep.txt'), 'mine');
  await put(path.join(outside, 'x [500]', 'y', 'snapshot.json'), JSON.stringify({ version: 1, appid: 500, name: 'x', files: [], registry: [], deletedAt: 1 }));
  const gameDir = path.join(s.backupDir, 'Trash', 'Test Game [500]');
  await fs.symlink(path.join(outside, 'x [500]', 'y'), path.join(gameDir, 'linked'), 'junction');
  await fs.symlink(path.join(outside, 'x [500]'), path.join(s.backupDir, 'Trash', 'Link [500]'), 'junction');
  await fs.rm(path.join(gameDir, old.id, 'files'), { recursive: true });
  await fs.symlink(outside, path.join(gameDir, old.id, 'files'), 'junction');
  const before = await tree(outside);
  assert.deepEqual((await s.trashed()).map((x) => x.id), [old.id]);
  assert.equal(await s.engine.purgeTrash(Date.now() + 31 * DAY), 1);
  assert.deepEqual(await tree(outside), before);
});

test('trash: emptying deletes only the backups named', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play(); await s.play();
  const [, second, oldest] = await s.snaps();
  await s.engine.deleteBackups(500, [oldest.id]);
  const shown = (await s.engine.view()).trash.map(({ appid, id }) => ({ appid, id }));
  await s.engine.deleteBackups(500, [second.id]); // deleted after the question was asked
  assert.deepEqual(await s.engine.emptyTrash(shown), { deleted: 1, bytes: 1, failed: 0, error: '' });
  assert.deepEqual((await s.trashed()).map((x) => x.id), [second.id]);
});

test('trash: moving the backup location takes the Trash along', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  await s.engine.deleteBackups(500, [(await s.snaps())[1].id]);
  const before = await tree(s.backupDir);
  const to = path.join(s.dir, 'New Place');
  assert.deepEqual(await s.engine.changeLocation(to, true), { dir: to, moved: 1, leftovers: false });
  assert.deepEqual(await tree(to), before);
  assert.equal(await fs.access(s.backupDir).then(() => true, () => false), false);
  assert.equal(s.engine.trash.length, 1);

  const third = path.join(s.dir, 'Third');
  await s.engine.changeLocation(third, false); // left behind, the Trash stays put
  assert.deepEqual(await tree(to), before);
  assert.equal(s.engine.trash.length, 0);
});

test('trash: a damaged backup in the Trash stops the move, and nothing is lost', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play();
  await s.engine.deleteBackups(500, [(await s.snaps())[1].id]);
  const [gone] = await s.trashed();
  await fs.writeFile(path.join(gone.dir, 'files', 'winDocuments', 'Test Game', 'a.sav'), 'bad');
  await assert.rejects(s.engine.changeLocation(path.join(s.dir, 'N'), true), /still in the old location/);
  assert.equal(s.engine.settings.backupDir, s.backupDir);
  assert.equal((await s.trashed()).length, 1);
});

test('change location: backups already marked as damaged move exactly as they are, in and out of the Trash', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play(); await s.play();
  const [, changed, lost] = await s.snaps();
  const sav = (dir: string) => path.join(dir, 'files', 'winDocuments', 'Test Game', 'a.sav');
  await fs.writeFile(sav(changed.dir), 'bad');
  await fs.rm(sav(lost.dir));
  assert.equal((await s.engine.checkBackups()).damaged.length, 2);
  await s.engine.deleteBackups(500, [lost.id]);
  const to = path.join(s.dir, 'N'), before = await tree(s.backupDir);
  assert.equal((await s.engine.changeLocation(to, true)).moved, 2);
  assert.deepEqual(await tree(to), before);
  assert.deepEqual(s.state().backups.map((b) => b.damaged), [false, true]);
  assert.equal(s.engine.trash[0].damaged, true);
});

test('trash: a recovered damaged backup is not pinned, as it is never removed automatically', async (t) => {
  const s = await setup(t, 1);
  await s.play();
  const [old] = await s.snaps();
  await fs.writeFile(path.join(old.dir, 'files', 'winDocuments', 'Test Game', 'a.sav'), 'bad');
  await s.engine.checkBackups(); await s.play();
  await s.engine.deleteBackups(500, [old.id]);
  assert.deepEqual(await s.engine.recoverBackup(500, old.id), { name: 'Test Game', pinned: false });
  await s.play();
  assert.ok((await s.snaps()).some((b) => b.id === old.id && b.damaged));
});

test('trash: a backup open in another program stays as it was, and can be tried again', async (t) => {
  const s = await setup(t);
  await s.play(); await s.play(); await s.play();
  const [, second, first] = await s.snaps();
  /** Another program working in the folder, which stops Windows from moving it. */
  const hold = async (dir: string) => {
    const child = spawn(process.execPath, ['-e', 'console.log(1);setInterval(()=>{},1000)'], { cwd: dir });
    const release = async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); } };
    t.after(release);
    await once(child.stdout, 'data');
    return release;
  };
  const before = await tree(first.dir);
  let release = await hold(path.join(first.dir, 'files'));
  assert.deepEqual(await s.engine.deleteBackups(500, [second.id, first.id]), { deleted: 1, inUse: [first.id] });
  assert.deepEqual(await tree(first.dir), before);
  assert.deepEqual((await s.trashed()).map((x) => x.id), [second.id]);
  await release();
  assert.deepEqual(await s.engine.deleteBackups(500, [first.id]), { deleted: 1, inUse: [] });

  const gone = must((await s.trashed()).find((x) => x.id === first.id)), inTrash = await tree(gone.dir);
  release = await hold(path.join(gone.dir, 'files'));
  assert.equal(await s.engine.recoverBackup(500, first.id), 'in use');
  assert.deepEqual(await tree(gone.dir), inTrash);
  await release();
  assert.deepEqual(await s.engine.recoverBackup(500, first.id), { name: 'Test Game', pinned: false });
  assert.equal((await s.snaps()).length, 2);
});
