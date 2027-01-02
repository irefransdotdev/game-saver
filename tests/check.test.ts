import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { onlyDamagedLeft, problemText, usableFiles } from '../src/shared/labels.ts';
import { listSnapshots, prune } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { installGame, makeWorld, must, noRegistry, put, tree } from './helpers.ts';
import type { ManifestGames, Progress, RegistryAccess } from '../src/shared/types.ts';

const DB = (reg: string[]): { games: ManifestGames } & Record<string, unknown> => ({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games: { 500: [{ name: 'Test Game', primary: true, files: ['<winDocuments>/Test Game'], registry: reg }] } });

async function setup(t: TestContext, { reg = [], registry = noRegistry }: { reg?: string[]; registry?: RegistryAccess } = {}) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify(DB(reg)));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 3 }));
  const running = new Set<number>();
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry };
  const engine = new Engine({ dataDir, sys, pollMs: 15, settle: { intervalMs: 20, maxMs: 500 } });
  t.after(() => engine.watcher.stop());
  const save = path.join(w.env.documents, 'Test Game', 'a.sav');
  const snaps = () => listSnapshots(w.backupDir, game);
  /** Writes the save and backs it up, returning the new backup and its stored copy. */
  const backUp = async (content: string) => {
    await put(save, content);
    assert.equal((await engine.backup(500)).status, 'created');
    const [snap] = await snaps();
    return { ...snap, stored: path.join(snap.dir, 'files', 'winDocuments', 'Test Game', 'a.sav') };
  };
  await put(save, 'start');
  await engine.init();
  return { ...w, game, engine, save, snaps, backUp, state: () => must(engine.games.get(500)) };
}

const flags = async (s: Awaited<ReturnType<typeof setup>>) => (await s.snaps()).map((x) => x.damaged === true);

test('a healthy set is read and nothing is written', async (t) => {
  const s = await setup(t);
  await s.backUp('one'); await s.backUp('two');
  const before = await tree(s.backupDir);
  const seen: Progress[] = [];
  s.engine.on('progress', (p) => seen.push(p));
  assert.deepEqual(await s.engine.checkBackups(), { checked: 2, damaged: [], unreadable: 0 });
  assert.deepEqual(await tree(s.backupDir), before);
  assert.deepEqual(seen.map((p) => [p.action, p.done, p.total]), [['check', 0, 2], ['check', 1, 2], ['check', 0, 0]]);
  assert.equal(s.engine.checkState.running, null);
  assert.equal(must(s.engine.checkState.last).checked, 2);
});

test('changed content and a missing file are damage, and the mark goes once the file is right again', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one'), two = await s.backUp('two');
  await put(two.stored, 'owt'); // the same size
  await fs.rm(one.stored);
  const result = await s.engine.checkBackups();
  assert.deepEqual(result.damaged, [two, one].map((b) => ({ appid: 500, name: 'Test Game', id: b.id, createdAt: b.createdAt })));
  assert.equal(result.checked, 2);
  assert.deepEqual(await flags(s), [true, true]);
  assert.deepEqual(s.state().backups.map((b) => b.damaged), [true, true]);

  await put(two.stored, 'two');
  assert.equal((await s.engine.checkBackups()).damaged.length, 1);
  assert.deepEqual(await flags(s), [false, true]);
  assert.equal('damaged' in JSON.parse(await fs.readFile(path.join(two.dir, 'snapshot.json'), 'utf8')), false);
});

test('a damaged .reg file is damage', async (t) => {
  const registry: RegistryAccess = { exists: async () => true, export: (key, file) => fs.writeFile(file, `[${key.replace('HKCU', 'HKEY_CURRENT_USER')}]\r\n`, 'utf16le'), import: async () => {} };
  const s = await setup(t, { reg: ['HKCU/Software/Test Game'], registry });
  const snap = await s.backUp('one');
  assert.equal((await s.engine.checkBackups()).damaged.length, 0);
  await fs.appendFile(path.join(snap.dir, 'registry', '0.reg'), 'x');
  assert.equal((await s.engine.checkBackups()).damaged.length, 1);
  assert.deepEqual(await flags(s), [true]);
});

test('a copy that cannot be read is not damage and leaves the mark as it was', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  await fs.rm(snap.stored); await fs.mkdir(snap.stored); // reading a folder fails, but not as a missing file does
  assert.deepEqual(await s.engine.checkBackups(), { checked: 0, damaged: [], unreadable: 1 });
  assert.deepEqual(await flags(s), [false]);

  await fs.rmdir(snap.stored);
  await s.engine.checkBackups();
  await fs.mkdir(snap.stored);
  assert.equal((await s.engine.checkBackups()).unreadable, 1);
  assert.deepEqual(await flags(s), [true]);
});

test('an unavailable drive fails the check, and one unplugged midway marks nothing', async (t) => {
  const s = await setup(t);
  await s.backUp('one'); await s.backUp('two');
  const away = `${s.backupDir} unplugged`;
  // Gone after the first backup was read, and before the second.
  const unplug = (p: Progress) => { if (p.action === 'check' && p.done === 1) renameSync(s.backupDir, away); };
  s.engine.on('progress', unplug);
  assert.deepEqual(await s.engine.checkBackups(), { checked: 1, damaged: [], unreadable: 1 });
  s.engine.off('progress', unplug);
  await fs.rename(away, s.backupDir);
  assert.deepEqual(await flags(s), [false, false]);

  s.engine.settings = { ...s.engine.settings, backupDir: 'Q:\\No such drive' };
  await assert.rejects(s.engine.checkBackups(), /Drive Q:\\ is not available/);
});

test('after damage to the latest, the game is not ok and a fresh backup can be made', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  assert.equal(s.state().status, 'ok');
  await put(snap.stored, 'bad');
  await s.engine.checkBackups();
  assert.equal(s.state().status, 'changed');
  assert.equal((await s.engine.backup(500)).status, 'created'); // same times and same content as the damaged one
  assert.equal(s.state().status, 'ok');
  assert.deepEqual(await flags(s), [false, true]);
});

test('damaged backups do not use up the keep limit and are not removed', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one'), two = await s.backUp('two');
  await put(two.stored, 'bad');
  await s.engine.checkBackups();
  await s.backUp('three'); await s.backUp('four'); await s.backUp('five');
  const left = (await s.snaps()).map((x) => x.id);
  assert.ok(left.includes(two.id) && !left.includes(one.id));
  assert.equal(left.length, 4); // three good ones and the damaged one
  await prune(s.backupDir, s.game, 1);
  assert.deepEqual(await flags(s), [false, true]);
});

test('a damaged backup cannot be restored, shared or pinned, but can be unpinned', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  await s.engine.pin(500, snap.id, true);
  await put(snap.stored, 'bad');
  await s.engine.checkBackups();
  await put(snap.stored, 'one'); // still refused until a check says it is fine
  await put(s.save, 'now');
  await assert.rejects(s.engine.previewRestore(500, snap.id), /damaged/);
  await assert.rejects(s.engine.restore(500, snap.id), /damaged, so nothing was restored/);
  await assert.rejects(s.engine.share(500, snap.id, undefined, path.join(s.dir, 'a.gamesave')), /cannot be shared/);
  await assert.rejects(s.engine.pin(500, snap.id, true), /cannot be pinned/);
  assert.equal(await fs.readFile(s.save, 'utf8'), 'now');
  assert.equal((await s.snaps()).length, 1);
  await s.engine.pin(500, snap.id, false);
  assert.deepEqual([(await s.snaps())[0].pinned, ...await flags(s)], [false, true]);
});

test('an automatic backup runs between two checked backups, and one removed meanwhile is skipped', async (t) => {
  const s = await setup(t);
  await s.backUp('one'); await s.backUp('two'); await s.backUp('three');
  await put(s.save, 'four');
  const order: string[] = [];
  let auto: Promise<unknown> | undefined;
  s.engine.on('activity', () => {
    const a = s.engine.activity;
    if (!a) return;
    order.push(a.action);
    auto ??= s.engine.backup(500, 'auto'); // asked for while the first one is being read
  });
  const result = await s.engine.checkBackups();
  await auto;
  assert.deepEqual(order.slice(0, 3), ['check', 'backup', 'check']);
  // The backup pruned the oldest one, which the check had not reached yet.
  assert.deepEqual(result, { checked: 2, damaged: [], unreadable: 0 });
});

test('quick look: a missing, renamed or cut short file is found once, and a put right one is cleared on Rescan', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one'), two = await s.backUp('two');
  const told: string[][] = [];
  s.engine.on('backups-damaged', (found) => told.push(found.map((b) => b.id)));
  const before = await tree(s.backupDir);
  assert.deepEqual(await s.engine.quickLook({ recheck: true }), []);
  assert.deepEqual(await tree(s.backupDir), before);                    // nothing written when all is well

  await fs.rename(two.stored, `${two.stored}.test`);
  await put(one.stored, 'on');
  assert.deepEqual((await s.engine.quickLook()).map((b) => b.id), [two.id, one.id]);
  assert.deepEqual(s.state().backups.map((b) => b.damaged), [true, true]);
  assert.equal(s.state().status, 'changed');
  assert.deepEqual(await s.engine.quickLook({ recheck: true }), []);    // known already
  assert.deepEqual(told, [[two.id, one.id]]);

  await fs.rename(`${two.stored}.test`, two.stored);
  await s.engine.quickLook();
  assert.deepEqual(await flags(s), [true, true]);                       // only Rescan reads marked ones again
  await s.engine.quickLook({ recheck: true });
  assert.deepEqual(await flags(s), [false, true]);
});

test('quick look: changed contents of the same size are left to the full check, whose result stays in step', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one'), two = await s.backUp('two');
  await put(one.stored, 'eno');
  assert.deepEqual(await s.engine.quickLook({ recheck: true }), []);
  assert.equal((await s.engine.checkBackups()).damaged.length, 1);
  await fs.rm(two.stored);
  await s.engine.quickLook({ recheck: true });
  assert.deepEqual(must(s.engine.checkState.last).damaged.map((b) => b.id), [one.id, two.id]);
  await put(one.stored, 'one');
  await s.engine.quickLook({ recheck: true });
  assert.deepEqual(must(s.engine.checkState.last).damaged.map((b) => b.id), [two.id]);
});

test('quick look: an unavailable drive and a copy that cannot be read mark nothing', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  await fs.rm(snap.stored); await fs.mkdir(snap.stored);
  assert.deepEqual(await s.engine.quickLook(), []);
  assert.deepEqual(await flags(s), [false]);
  s.engine.settings = { ...s.engine.settings, backupDir: 'Q:\\No such drive' };
  await s.engine.quickLook().then((found) => assert.deepEqual(found, []), () => {});
});

test('the reason is saved with the mark, kept current, and removed with it', async (t) => {
  const s = await setup(t);
  const folder = path.dirname(s.save);
  await put(path.join(folder, 'b.sav'), 'bbb'); await put(path.join(folder, 'c.sav'), 'ccc');
  const snap = await s.backUp('one');
  const stored = (name: string) => path.join(path.dirname(snap.stored), name);
  const reason = () => s.state().backups[0].problem;
  const text = () => problemText(s.state().backups[0]);
  await fs.rename(stored('b.sav'), stored('b.off'));
  await s.engine.quickLook();
  assert.equal(text(), '1 of 3 files is missing: b.sav');
  await put(stored('c.sav'), 'c');
  await s.engine.quickLook();                                           // one more went wrong
  assert.equal(text(), '2 of 3 files are missing or incomplete: b.sav and c.sav');
  await put(snap.stored, 'eno');
  await s.engine.checkBackups();                                        // only reading finds this one
  assert.deepEqual(reason(), { missing: 1, incomplete: 1, changed: 1, names: ['a.sav', 'b.sav', 'c.sav'] });
  await s.engine.quickLook({ recheck: true });                          // which does not forget it
  assert.equal(must(reason()).changed, 1);
  await fs.rename(stored('b.off'), stored('b.sav')); await put(stored('c.sav'), 'ccc'); await put(snap.stored, 'one');
  await s.engine.quickLook({ recheck: true });
  assert.deepEqual([reason(), ...await flags(s)], [undefined, false]);
  assert.equal('problem' in JSON.parse(await fs.readFile(path.join(snap.dir, 'snapshot.json'), 'utf8')), false);
});

test('a mark without a reason, from an older version, gets one', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  const file = path.join(snap.dir, 'snapshot.json');
  await put(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), damaged: true }));
  await fs.rm(snap.stored);
  const told: unknown[] = []; s.engine.on('backups-damaged', (f) => told.push(f));
  await s.engine.quickLook();
  assert.equal(problemText(s.state().backups[0]), 'Its only file is missing: a.sav');
  assert.deepEqual(told, []);
});

test('a damaged backup can be deleted and recovered, even the only one, unless it is pinned', async (t) => {
  const s = await setup(t);
  const snap = await s.backUp('one');
  await s.engine.pin(500, snap.id, true);
  await put(snap.stored, 'bad');
  await s.engine.checkBackups();
  await assert.rejects(s.engine.deleteBackups(500, [snap.id]), /pinned backups are kept/);
  await s.engine.pin(500, snap.id, false);
  assert.deepEqual(await s.engine.deleteBackups(500, [snap.id]), { deleted: 1, inUse: [] });
  assert.equal(s.state().backups.length, 0);
  assert.deepEqual([must(s.engine.checkState.last).checked, must(s.engine.checkState.last).damaged.length], [0, 0]);
  await s.engine.recoverBackup(500, s.engine.trash[0].id);
  assert.equal(problemText(s.state().backups[0]), 'Its only file has changed: a.sav');
});

test('reasons in words, and when only damaged backups are left', () => {
  const say = (missing: number, incomplete: number, changed: number, names: string[]) => problemText({ files: 7, problem: { missing, incomplete, changed, names } });
  assert.equal(say(0, 0, 5, ['a', 'b', 'c']), '5 of 7 files have changed: a, b, c and 2 more');
  assert.equal(say(1, 1, 1, ['a', 'b', 'c']), '3 of 7 files are missing, incomplete or changed: a, b and c');
  assert.equal(problemText({ files: 7 }), 'Some files no longer match');
  assert.equal(usableFiles({ files: 7, problem: { missing: 1, incomplete: 0, changed: 0, names: ['a'] } }), 6);
  const backup = { id: '1', createdAt: 1, reason: 'manual' as const, pinned: false, bytes: 1, files: 1 };
  const left = (status: 'none' | 'ok', ...damaged: boolean[]) => onlyDamagedLeft({ status, backups: damaged.map((d) => ({ ...backup, damaged: d })) });
  assert.deepEqual([left('none', true, true), left('none', true, false), left('ok', true), left('none')], [true, false, false, false]);
});

test('one game can be checked again: it reads contents too, and Settings stays in step', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one'), two = await s.backUp('two');
  await fs.cp(path.dirname(one.dir), path.join(s.backupDir, 'Other Game [600]'), { recursive: true });
  const other = path.join(s.backupDir, 'Other Game [600]', path.basename(one.dir), 'snapshot.json');
  await put(other, JSON.stringify({ ...JSON.parse(await fs.readFile(other, 'utf8')), appid: 600, name: 'Other Game' }));
  await fs.rename(one.stored, `${one.stored}.test`);
  await put(two.stored, 'owt'); // the same size
  await s.engine.checkBackups();
  const at = must(s.engine.checkState.last).at;

  const seen: Progress[] = [];
  s.engine.on('progress', (p) => seen.push(p));
  await fs.rename(`${one.stored}.test`, one.stored);
  const result = await s.engine.checkGame(500);
  assert.deepEqual([result.checked, result.damaged.map((b) => b.id)], [2, [two.id]]);
  assert.deepEqual(await flags(s), [true, false]);
  assert.deepEqual(seen.map((p) => 'only' in p && [p.appid, p.only, p.done, p.total]), [[500, true, 0, 2], [500, true, 1, 2], [500, true, 0, 0]]);
  assert.equal(s.engine.checkState.running, null);
  assert.equal(must(s.engine.checkState.last).at, at);
  assert.deepEqual(must(s.engine.checkState.last).damaged.filter((b) => b.appid === 500).map((b) => b.id), [two.id]);

  await put(two.stored, 'two');
  assert.deepEqual((await s.engine.checkGame(500)).damaged, []);
  assert.deepEqual(s.state().backups.map((b) => b.damaged), [false, false]);
  await fs.rename(s.backupDir, `${s.backupDir} away`);
  await assert.rejects(s.engine.checkGame(500));
});

test('a damaged newest backup needs a fresh one, even when an older one holds the same saves', async (t) => {
  const s = await setup(t);
  const one = await s.backUp('one');
  const two = await s.backUp('two');
  await s.engine.restore(500, one.id); // the saves are those of the older backup again
  for (const x of await s.snaps()) if (x.reason === 'pre-restore') await fs.rm(x.dir, { recursive: true });
  await s.engine.scan();
  assert.equal(s.state().status, 'ok');
  await fs.rm(two.stored);
  await s.engine.quickLook();
  assert.equal(s.state().status, 'changed');
  assert.equal((await s.engine.backup(500)).status, 'created');
  assert.equal(s.state().status, 'ok');
  await fs.rm(one.stored); // an older damaged one changes nothing
  await s.engine.quickLook();
  assert.equal(s.state().status, 'ok');
});
