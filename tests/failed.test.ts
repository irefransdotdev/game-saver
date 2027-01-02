import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listSnapshots } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { installGame, makeWorld, must, noRegistry, put } from './helpers.ts';
import type { AutoBackupResult, ManifestGames } from '../src/shared/types.ts';

const KEY = 'HKEY_CURRENT_USER\\Software\\Test Game';
const DB: { games: ManifestGames } & Record<string, unknown> = { version: 1, etag: null, checkedAt: Date.now(), total: 5000, games: { 500: [{ name: 'Test Game', primary: true, files: ['<winDocuments>/Test Game'], registry: [KEY] }] } };

/** A game with one backup, whose next backups fail while `broken` is set. */
async function setup(t: TestContext) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify(DB));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 3 }));
  const running = new Set<number>(), fault = { broken: false };
  const registry = {
    ...noRegistry, exists: async () => fault.broken,
    export: async () => { throw new Error('Could not read it.'); },
  };
  const engine = new Engine({ dataDir, sys: { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry }, pollMs: 15, settle: { intervalMs: 20, maxMs: 500 } });
  t.after(() => engine.watcher.stop());
  const save = path.join(w.env.documents, 'Test Game', 'a.sav');
  await put(save, 'one');
  await engine.init();
  await engine.backup(500);
  const play = async (content: string): Promise<AutoBackupResult> => {
    running.add(500); await once(engine.watcher, 'started');
    await put(save, content);
    const began = once(engine, 'auto-backup-start'), done = once(engine, 'auto-backup');
    running.clear(); assert.deepEqual(await began, [{ appid: 500, name: 'Test Game' }]);
    const [result] = await done; await engine.idle();
    return result;
  };
  return { ...w, engine, save, fault, play, snaps: () => listSnapshots(w.backupDir, game), state: () => must(engine.games.get(500)) };
}

test('a backup that fails after closing is remembered with its reason until one works', async (t) => {
  const s = await setup(t);
  assert.equal(s.state().failed, undefined);
  s.fault.broken = true;
  assert.deepEqual(await s.play('two'), { name: 'Test Game', appid: 500, status: 'failed', error: 'Could not read it.' });
  assert.equal(s.state().status, 'changed');
  assert.equal(must((await s.engine.view()).games.find((g) => g.appid === 500)).failed, 'Could not read it.');
  assert.equal((await s.snaps()).length, 1); // nothing half-finished is kept
  await s.engine.scan();
  assert.equal(s.state().failed, 'Could not read it.');
  s.fault.broken = false;
  assert.equal((await s.engine.backup(500)).status, 'created');
  assert.equal(s.state().failed, undefined);
  assert.equal(s.state().status, 'ok');
});

test('backups that cannot be reached are not called a failed backup', async (t) => {
  const s = await setup(t);
  await put(s.save, 'two');
  await fs.rename(s.backupDir, `${s.backupDir} away`);
  await assert.rejects(s.engine.backup(500));
  assert.equal(s.state().failed, undefined);
});
