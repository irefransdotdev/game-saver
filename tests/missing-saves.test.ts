import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { listSnapshots } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { installGame, makeWorld, must, noRegistry, put } from './helpers.ts';
import type { ManifestGames, SnapshotData } from '../src/shared/types.ts';

const DB: { games: ManifestGames } & Record<string, unknown> = { version: 1, etag: null, checkedAt: Date.now(), total: 5000, games: { 500: [{ name: 'Test Game', primary: true, files: ['<winDocuments>/Test Game'], registry: [] }] } };

async function setup(t: TestContext) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify(DB));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 3 }));
  const running = new Set<number>();
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry: noRegistry };
  const engine = new Engine({ dataDir, sys, pollMs: 15, settle: { intervalMs: 20, maxMs: 500 } });
  t.after(() => engine.watcher.stop());
  const saves = path.join(w.env.documents, 'Test Game');
  const warned: { appid: number; name: string }[] = [];
  engine.on('saves-missing', (g) => warned.push(g));
  /** Starts the game, does something while it runs, then closes it and waits for everything that follows. */
  const play = async (during: () => Promise<unknown>, event: 'auto-backup' | 'saves-missing' = 'auto-backup') => {
    running.add(500); await once(engine.watcher, 'started');
    await during();
    const done = once(engine, event);
    running.clear(); await done; await engine.idle();
  };
  const wipe = () => fs.rm(saves, { recursive: true });
  return { ...w, engine, saves, warned, play, wipe, snaps: () => listSnapshots(w.backupDir, game), state: () => must(engine.games.get(500)) };
}

/** A game with saves and one backup. */
async function backedUp(t: TestContext) {
  const s = await setup(t);
  await put(path.join(s.saves, 'a.sav'), 'progress');
  await s.engine.init();
  await s.engine.backup(500);
  return s;
}

/** Rewrites the only backup's description, as a check or an import would leave it. */
async function mark(s: Awaited<ReturnType<typeof setup>>, change: Partial<SnapshotData>) {
  const [snap] = await s.snaps();
  const json = path.join(snap.dir, 'snapshot.json');
  const data: SnapshotData = JSON.parse(await fs.readFile(json, 'utf8'));
  await fs.writeFile(json, JSON.stringify({ ...data, ...change }));
}

test('warns when a game closes with its saves gone and there is a backup', async (t) => {
  const s = await backedUp(t);
  assert.equal(s.state().missing, false);
  await s.play(s.wipe);
  assert.deepEqual(s.warned, [{ appid: 500, name: 'Test Game' }]);
  assert.equal(s.state().missing, true);
  assert.equal(must((await s.engine.view()).games.find((g) => g.appid === 500)).missing, true);
});

test('silent when there is no backup', async (t) => {
  const s = await setup(t);
  await s.engine.init();
  await s.play(async () => {});
  assert.deepEqual(s.warned, []);
  assert.equal(s.state().missing, false);
});

for (const [kind, change] of [['imported', { reason: 'imported' }], ['damaged', { damaged: true }]] as const) {
  test(`silent when the only backup is ${kind}`, async (t) => {
    const s = await backedUp(t);
    await mark(s, change);
    await s.play(s.wipe);
    assert.deepEqual(s.warned, []);
    assert.equal(s.state().missing, false);
  });
}

test('warns with auto backup off', async (t) => {
  const s = await backedUp(t);
  await s.engine.updateSettings({ autoBackup: false });
  await s.play(s.wipe, 'saves-missing');
  assert.equal(s.warned.length, 1);
  assert.equal(s.state().missing, true);
});

test('startup and rescan never warn', async (t) => {
  const s = await backedUp(t);
  await s.wipe();
  const again = new Engine({ dataDir: s.engine.dataDir, sys: s.engine.sys });
  t.after(() => again.watcher.stop());
  again.on('saves-missing', () => assert.fail('warned without a game closing'));
  await again.init();
  await again.scan();
  assert.equal(must(again.games.get(500)).status, 'none');
  assert.equal(must(again.games.get(500)).missing, false);
  await s.engine.scan();
  assert.deepEqual(s.warned, []);
  assert.equal(s.state().missing, false);
});

test('the mark survives a rescan and clears after a restore', async (t) => {
  const s = await backedUp(t);
  await s.play(s.wipe);
  await s.engine.scan();
  assert.equal(s.state().missing, true);
  const [snap] = await s.snaps();
  await s.engine.restore(500, snap.id);
  assert.equal(s.state().missing, false);
  await s.engine.scan();
  assert.equal(s.state().missing, false);
  assert.equal(s.warned.length, 1);
});

test('the mark clears when a rescan finds saves again', async (t) => {
  const s = await backedUp(t);
  await s.play(s.wipe);
  await put(path.join(s.saves, 'a.sav'), 'new game');
  await s.engine.scan();
  assert.equal(s.state().missing, false);
});
