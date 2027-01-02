import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listSnapshots } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { catchUpNotice } from '../src/shared/catch-up.ts';
import { backupAllLabel } from '../src/shared/labels.ts';
import { installGame, makeWorld, must, noRegistry, put } from './helpers.ts';
import type { AutoBackupResult, ManifestGames } from '../src/shared/types.ts';

const NAMES: Record<number, string> = { 1: 'Alpha', 2: 'Beta', 3: 'Online' };

/** Alpha has a backup, Beta has saves but no backup, and Online has no saves. */
async function setup(t: TestContext, { pollMs = 15, backUp = true } = {}) {
  const w = await makeWorld(t);
  const games: ManifestGames = {};
  for (const id of [1, 2, 3]) {
    await installGame(w.env, id, NAMES[id], NAMES[id]);
    games[id] = [{ name: NAMES[id], primary: true, files: [`<winDocuments>/${NAMES[id]}`], registry: [] }];
  }
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 5 }));
  const running = new Set<number>();
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry: noRegistry };
  const make = () => {
    const e = new Engine({ dataDir, sys, pollMs, settle: { intervalMs: 5, maxMs: 200 } });
    t.after(() => e.watcher.stop());
    return e;
  };
  const engine = make();
  const save = (id: number, content: string) => put(path.join(w.env.documents, NAMES[id], 'a.sav'), content);
  await save(1, 'one'); await save(2, 'one');
  await engine.init();
  if (backUp) await engine.backup(1);
  const moved = path.join(w.dir, 'Moved');
  const close = async (id: number, e = engine) => {
    running.add(id); await once(e.watcher, 'started');
    running.delete(id); await once(e.watcher, 'exited');
  };
  return { ...w, engine, make, save, close, moved, unplug: () => fs.rename(w.backupDir, moved), plug: () => fs.rename(moved, w.backupDir),
    there: (dir: string) => fs.access(dir).then(() => true, () => false), count: async (id: number, dir = w.backupDir) => (await listSnapshots(dir, { appid: id, name: NAMES[id] })).length };
}
const statuses = (e: Engine) => [1, 2, 3].map((id) => must(e.games.get(id)).status);

test('a missing folder is noticed, and nothing is written there', async (t) => {
  const s = await setup(t, { pollMs: 60000 });
  assert.equal((await s.engine.view()).away, null);
  await s.unplug();
  const v = await s.engine.view();
  assert.equal(v.away, 'folder');
  assert.deepEqual(statuses(s.engine), ['away', 'away', 'none']);
  assert.ok(v.games.every((g) => !g.backups.length));
  assert.deepEqual(backupAllLabel(v.games), { count: 0, text: 'Back up games' });
  await assert.rejects(s.engine.backup(1), /is missing/);
  await assert.rejects(s.engine.backupAll(), /is missing/);
  await assert.rejects(s.engine.checkBackups(), /is missing/);
  await assert.rejects(s.engine.importFile(path.join(s.dir, 'x.gamesave')), /is missing/);
  assert.deepEqual(await s.engine.catchUp(), { created: [], damaged: [], failed: [] });
  assert.equal(await s.engine.findBackups(), false);
  assert.equal(await s.there(s.backupDir), false);
});

test('a folder that never held backups is not missing', async (t) => {
  const s = await setup(t, { backUp: false });
  assert.equal(await s.there(s.backupDir), false);
  assert.equal((await s.engine.view()).away, null);
  assert.deepEqual(statuses(s.engine), ['never', 'never', 'none']);
  assert.equal((await s.engine.backup(1)).status, 'created');
});

test('it is also noticed at the next start, and by a backup nobody looked for', async (t) => {
  const s = await setup(t, { pollMs: 60000 });
  await s.unplug();
  await assert.rejects(s.engine.backup(1), /is missing/);             // before any view or scan
  assert.equal(s.engine.away, 'folder');
  const next = s.make();
  await next.init();
  assert.equal(next.away, 'folder');
  assert.deepEqual(statuses(next), ['away', 'away', 'none']);
});

test('backups come back by themselves, and a changed game is caught up on', async (t) => {
  const s = await setup(t);
  await s.unplug(); await s.engine.view();
  await s.save(1, 'played meanwhile');
  const back = once(s.engine, 'backups-back');
  await s.plug(); await back;
  assert.equal(s.engine.away, null);
  assert.deepEqual(statuses(s.engine), ['changed', 'never', 'none']);
  assert.deepEqual(await s.engine.catchUp(), { created: ['Alpha'], damaged: [], failed: [] });
  assert.equal(await s.count(1), 2);
});

test('closing a game says so once, and even a game without a backup is caught up on after a restart', async (t) => {
  const s = await setup(t);
  await s.unplug(); await s.engine.view();
  const said: AutoBackupResult[] = [];
  s.engine.on('auto-backup', (r) => said.push(r));
  const told = once(s.engine, 'auto-backup');
  await s.close(2); await told;
  const empty = once(s.engine, 'auto-backup');
  await s.close(3); await empty;                                        // no saves, so there is nothing to back up
  assert.deepEqual(said, [{ appid: 2, name: 'Beta', status: 'away' }, { appid: 3, name: 'Online', status: 'empty', files: 0 }]);
  assert.deepEqual(s.engine.settings.owed, [2]);
  s.engine.watcher.stop(); await s.engine.idle();
  await s.plug();
  const next = s.make();
  await next.init();
  assert.deepEqual(await next.catchUp(), { created: ['Beta'], damaged: [], failed: [] });
  assert.deepEqual(next.settings.owed, []);
});

test('choosing the moved folder brings the backups back, and an empty one is a fresh start', async (t) => {
  const s = await setup(t, { pollMs: 60000 });
  await s.unplug(); await s.engine.view();
  const plan = await s.engine.planLocation(s.moved);
  assert.equal(plan.away, 'folder'); assert.equal(plan.found.snapshots, 1); assert.equal(plan.snapshots, 0);
  const fresh = path.join(s.dir, 'Fresh');
  assert.equal((await s.engine.planLocation(fresh)).found.snapshots, 0);
  await s.engine.changeLocation(fresh, false);
  assert.equal(s.engine.away, null);
  assert.deepEqual(statuses(s.engine), ['never', 'never', 'none']);
  await s.engine.changeLocation(s.moved, false);
  assert.deepEqual(statuses(s.engine), ['ok', 'never', 'none']);
});

test('an unplugged drive is told apart from a missing folder', async (t) => {
  const s = await setup(t, { pollMs: 60000 });
  let letter = ''; for (const l of 'QRTUVWXYZ') if (!await s.there(`${l}:\\`)) { letter = l; break; }
  s.engine.settings = { ...s.engine.settings, backupDir: `${letter}:\\Saves` };
  const v = await s.engine.view();
  assert.equal(v.away, 'drive'); assert.equal(v.freeBytes, null);
  await assert.rejects(s.engine.backup(1), /not available/);
});

test('the catch-up notification says why', () => {
  assert.equal(catchUpNotice(['Alpha'], [], true).text, "Alpha changed while your backups couldn't be reached. Its saves are backed up now.");
});
