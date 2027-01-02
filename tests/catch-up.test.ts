import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listSnapshots } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { catchUpNotice, damagedNotice } from '../src/shared/catch-up.ts';
import { installGame, makeWorld, must, noRegistry, put } from './helpers.ts';
import type { ManifestGames, Progress } from '../src/shared/types.ts';

const NAMES: Record<number, string> = { 1: 'Alpha', 2: 'Beta', 3: 'Gamma', 4: 'Never', 5: 'Empty' };

/** Alpha, Beta and Gamma have changed since their last backup, Never has none and Empty has no saves. */
async function setup(t: TestContext) {
  const w = await makeWorld(t);
  const games: ManifestGames = {};
  const ids = Object.keys(NAMES).map(Number);
  for (const id of ids) {
    await installGame(w.env, id, NAMES[id], NAMES[id]);
    games[id] = [{ name: NAMES[id], primary: true, files: [`<winDocuments>/${NAMES[id]}`], registry: [] }];
  }
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 5 }));
  const running = new Set<number>();
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry: noRegistry };
  const engine = new Engine({ dataDir, sys, pollMs: 15, settle: { intervalMs: 5, maxMs: 200 } });
  t.after(() => engine.watcher.stop());
  const save = (id: number, content: string) => put(path.join(w.env.documents, NAMES[id], 'a.sav'), content);
  for (const id of [1, 2, 3, 4]) await save(id, 'one');
  await engine.init();
  for (const id of [1, 2, 3]) { await engine.backup(id); await save(id, 'newer save'); }
  await engine.scan();
  const snaps = async (id: number) => listSnapshots(w.backupDir, must(engine.games.get(id)).game);
  const counts = async () => Promise.all(ids.map(async (id) => (await snaps(id)).length));
  return { ...w, engine, running, save, snaps, counts };
}

test('backs up changed games only, as automatic backups', async (t) => {
  const s = await setup(t);
  const progress: Progress[] = [];
  s.engine.on('progress', (p) => progress.push(p));
  assert.deepEqual(await s.engine.catchUp(), { created: ['Alpha', 'Beta', 'Gamma'], damaged: [], failed: [] });
  assert.deepEqual(await s.counts(), [2, 2, 2, 0, 0]);
  assert.equal((await s.snaps(1))[0].reason, 'auto');
  const last = must(progress.at(-1));
  assert.equal(last.done, last.total);                                  // the window's progress is cleared
  assert.deepEqual(await s.engine.catchUp(), { created: [], damaged: [], failed: [] });
});

test('running games are skipped, even before the watcher has seen them', async (t) => {
  const s = await setup(t);
  s.engine.watcher.stop();
  s.running.add(2);
  assert.deepEqual((await s.engine.catchUp()).created, ['Alpha', 'Gamma']);
  assert.deepEqual(await s.counts(), [2, 1, 2, 0, 0]);
});

test('nothing happens with auto backup off', async (t) => {
  const s = await setup(t);
  await s.engine.updateSettings({ autoBackup: false });
  assert.deepEqual(await s.engine.catchUp(), { created: [], damaged: [], failed: [] });
  assert.deepEqual(await s.counts(), [1, 1, 1, 0, 0]);
});

test('one failure does not stop the others', async (t) => {
  const s = await setup(t);
  const backup = s.engine.backup.bind(s.engine);
  s.engine.backup = (appid, ...rest) => (appid === 2 ? Promise.reject(new Error('disk trouble')) : backup(appid, ...rest));
  assert.deepEqual(await s.engine.catchUp(), { created: ['Alpha', 'Gamma'], damaged: [], failed: [{ name: 'Beta', error: 'disk trouble' }] });
});

test('quitting or turning auto backup off midway stops before the next game', async (t) => {
  const quit = await setup(t);
  let quitting = false;
  quit.engine.on('progress', () => { quitting = true; });              // during the first game
  assert.deepEqual((await quit.engine.catchUp(() => quitting)).created, ['Alpha']);
  assert.deepEqual(await quit.counts(), [2, 1, 1, 0, 0]);

  const off = await setup(t);
  off.engine.once('progress', () => { off.engine.updateSettings({ autoBackup: false }); });
  assert.deepEqual((await off.engine.catchUp()).created, ['Alpha']);
  assert.deepEqual(await off.counts(), [2, 1, 1, 0, 0]);
});

test('a game backed up in the meantime is not done again', async (t) => {
  const s = await setup(t);
  const manual = s.engine.backup(3);                                   // queued ahead of the catch-up
  assert.deepEqual((await s.engine.catchUp()).created, ['Alpha', 'Beta']);
  await manual;
  assert.equal((await s.snaps(3))[0].reason, 'manual');
});

test('wording for one, two and many games', () => {
  assert.deepEqual(catchUpNotice(['Elden Ring']), { title: 'Caught up on 1 game', text: 'Elden Ring changed while Game Saver was closed. Its saves are backed up now.' });
  assert.deepEqual(catchUpNotice(["Baldur's Gate 3", 'Elden Ring']), { title: 'Caught up on 2 games', text: "Baldur's Gate 3 and Elden Ring changed while Game Saver was closed. Their saves are backed up now." });
  assert.match(catchUpNotice(['A', 'B', 'C']).text, /^A, B and C changed/);
  assert.equal(catchUpNotice(['A', 'B', 'C', 'D', 'E']).title, 'Caught up on 5 games');
  assert.match(catchUpNotice(['A', 'B', 'C', 'D', 'E']).text, /^A, B, C and 2 more changed/);
});

test('damaged backups: one notification names the games and leads to the only one', () => {
  const b = (appid: number, name: string, id: string) => ({ appid, name, id, createdAt: 1 });
  assert.deepEqual(damagedNotice([b(1, 'A', 'x')]), { title: 'A backup is damaged', text: 'Files are missing or incomplete in a backup of A. Click to see it.', page: 'game-1' });
  assert.deepEqual(damagedNotice([b(1, 'A', 'x'), b(1, 'A', 'y'), b(2, 'B', 'x')]), { title: '3 backups are damaged', text: 'Files are missing or incomplete in backups of A and B. Click to see them.', page: undefined });
});

test('a damaged newest backup is given as the reason, not that the game changed', async (t) => {
  const s = await setup(t);
  await s.engine.catchUp();
  const [newest] = await s.snaps(1);
  await fs.rm(path.join(newest.dir, 'files', 'winDocuments', 'Alpha', 'a.sav'));
  await s.engine.quickLook();
  await s.save(2, 'newest save of all');
  await s.engine.scan();
  assert.deepEqual(await s.engine.catchUp(), { created: ['Alpha', 'Beta'], damaged: ['Alpha'], failed: [] });
  assert.deepEqual(catchUpNotice(['A'], ['A']), { title: 'Backed up again', text: 'The newest backup of A was damaged. Its saves are backed up again.' });
  assert.equal(catchUpNotice(['A', 'B'], ['A', 'B'], true).text, 'The newest backups of A and B were damaged. Their saves are backed up again.');
  assert.deepEqual(catchUpNotice(['A', 'B'], ['A']), { title: 'Caught up on 2 games', text: 'A and B changed or had a damaged backup. Their saves are backed up now.' });
});
