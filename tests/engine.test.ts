import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createSnapshot, listSnapshots, safeFolderName } from '../src/main/engine/backup.ts';
import { defaultBackupDir, Engine } from '../src/main/engine/engine.ts';
import { registry as realRegistry } from '../src/main/system/windows.ts';
import { installGame, makeWorld, must, noRegistry, put, tree } from './helpers.ts';
import type { ManifestGames, Progress, RegistryAccess, SnapshotData } from '../src/shared/types.ts';

const DB = (files: string[], reg: string[] = []): { games: ManifestGames } & Record<string, unknown> => ({ version: 1, etag: null, checkedAt: Date.now(), total: 5000, games: { 500: [{ name: 'Test Game', primary: true, files, registry: reg }] } });

interface Options { files?: string[]; reg?: string[]; registry?: RegistryAccess }

async function setup(t: TestContext, { files = ['<winDocuments>/Test Game'], reg, registry = noRegistry }: Options = {}) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify(DB(files, reg)));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 3 }));
  const running = new Set<number>();
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set(running), registry };
  const engine = new Engine({ dataDir, sys, pollMs: 15, settle: { intervalMs: 20, maxMs: 500 } });
  t.after(() => engine.watcher.stop());
  const saves = path.join(w.env.documents, 'Test Game');
  return { ...w, game, engine, running, saves, snaps: () => listSnapshots(w.backupDir, game), state: () => must(engine.games.get(500)) };
}

test('full cycle: back up, delete, restore, every hash equal', async (t) => {
  const s = await setup(t);
  await put(path.join(s.saves, 'slot 1', 'ünï™ 存档.sav'), Buffer.alloc(300000, 7), new Date('2024-02-03T04:05:06Z'));
  await put(path.join(s.saves, 'empty.flag'), '');
  await s.engine.init();
  assert.equal(s.state().status, 'never');
  const before = await tree(s.saves);
  assert.deepEqual(await s.engine.backup(500), { status: 'created', files: 2 });
  assert.equal(s.state().status, 'ok');
  await fs.rm(s.saves, { recursive: true });
  await s.engine.scan();
  assert.equal(s.state().status, 'none');
  assert.equal((await s.engine.backup(500)).status, 'empty');           // never replaces a good backup
  const [snap] = await s.snaps();
  await s.engine.restore(500, snap.id);
  assert.deepEqual(await tree(s.saves), before);
  assert.equal((await fs.stat(path.join(s.saves, 'slot 1', 'ünï™ 存档.sav'))).mtime.toISOString(), '2024-02-03T04:05:06.000Z');
  assert.equal(s.state().status, 'ok');
});

test('unchanged, touched-only, and changed saves', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'one');
  await s.engine.init();
  await s.engine.backup(500);
  assert.equal((await s.engine.backup(500)).status, 'unchanged');
  await fs.utimes(f, new Date(), new Date(Date.now() + 5000));
  await s.engine.scan(); assert.equal(s.state().status, 'changed');
  assert.equal((await s.engine.backup(500)).status, 'unchanged');
  assert.equal(s.state().status, 'ok');
  await put(f, 'two');
  assert.equal((await s.engine.backup(500)).status, 'created');
  assert.equal((await s.snaps()).length, 2);
});

test('restore saves the current state first, keeps extra files, and can be undone', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'old');
  await s.engine.init(); await s.engine.backup(500);
  const [old] = await s.snaps();
  await put(f, 'new progress'); await put(path.join(s.saves, 'extra.sav'), 'extra');
  const { currentSavedAt, backupSavedAt, ...preview } = await s.engine.previewRestore(500, old.id);
  assert.ok(currentSavedAt >= backupSavedAt && backupSavedAt > 0);
  assert.deepEqual({ ...preview, createdAt: 0 }, { createdAt: 0, files: 1, registry: 0, replaces: 1, steamCloud: false, playing: false, ownerInside: false, identical: false, currentIn: null });
  await fs.chmod(f, 0o444);                                             // read-only saves must still restore
  await s.engine.restore(500, old.id);
  assert.equal(await fs.readFile(f, 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(s.saves, 'extra.sav'), 'utf8'), 'extra');
  const safety = (await s.snaps()).find((x) => x.reason === 'pre-restore');
  await s.engine.restore(500, must(safety).id);
  assert.equal(await fs.readFile(f, 'utf8'), 'new progress');
});

test('a restore says when the backup is identical, and which backup already holds the current saves', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'one');
  await s.engine.init(); await s.engine.backup(500);
  const [one] = await s.snaps();
  const look = async (id: string) => { const { identical, currentIn } = await s.engine.previewRestore(500, id); return { identical, currentIn }; };
  assert.deepEqual(await look(one.id), { identical: true, currentIn: null });
  await fs.utimes(f, new Date(), new Date()); // another date, but the same contents
  assert.equal((await look(one.id)).identical, true);

  const { mtime } = await fs.stat(f);
  await fs.writeFile(f, 'two'); await fs.utimes(f, mtime, mtime); // the same size and date, but other contents
  assert.deepEqual(await look(one.id), { identical: false, currentIn: null });
  await put(f, 'three'); await s.engine.backup(500);
  const [three] = await s.snaps();
  assert.deepEqual(await look(one.id), { identical: false, currentIn: three.createdAt });
  await s.engine.restore(500, one.id);
  assert.equal((await s.snaps()).length, 2); // as it said: no second copy
  assert.equal((await look(one.id)).identical, true);

  await put(f, 'four, not backed up');
  assert.deepEqual(await look(one.id), { identical: false, currentIn: null });
  await s.engine.restore(500, one.id);
  assert.equal((await s.snaps()).filter((x) => x.reason === 'pre-restore').length, 1);
  await put(path.join(s.saves, 'extra.sav'), 'extra');
  assert.equal((await look(one.id)).identical, false);
});

test('switching between backups makes no copies of saves that are already backed up', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'one');
  await s.engine.init(); await s.engine.backup(500);
  await put(f, 'two'); await s.engine.backup(500);
  await put(f, 'three'); await s.engine.backup(500);
  const [three, two, one] = await s.snaps();
  for (const [to, holds] of [[one, 'one'], [two, 'two'], [one, 'one'], [three, 'three']] as const) {
    await s.engine.restore(500, to.id);
    assert.equal(await fs.readFile(f, 'utf8'), holds);
  }
  assert.equal((await s.snaps()).length, 3);

  await s.engine.restore(500, one.id);
  await fs.rm(path.join(one.dir, 'files', 'winDocuments', 'Test Game', 'a.sav')); // no longer holds it, though not marked as damaged yet
  await s.engine.restore(500, two.id);
  const [copy] = await s.snaps();
  assert.equal(copy.reason, 'pre-restore');
  assert.equal(await fs.readFile(path.join(copy.dir, 'files', 'winDocuments', 'Test Game', 'a.sav'), 'utf8'), 'one');
});

test('the active backup is the one that matches the saves, and backing those up again makes no copy', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'one');
  const active = () => s.engine.games.get(500)?.active;
  await s.engine.init();
  assert.equal(active(), null);
  await s.engine.backup(500);
  await put(f, 'two!'); await s.engine.backup(500);
  const [two, one] = await s.snaps();
  assert.equal(active(), two.id);

  assert.deepEqual(await s.engine.restore(500, one.id), { restored: 1, kept: false, active: true });
  assert.equal(active(), one.id);
  assert.equal((await s.engine.backup(500, 'auto')).status, 'unchanged'); // opened and closed without playing
  assert.equal((await s.snaps()).length, 2);

  await put(f, 'played on from one'); await s.engine.scan();
  assert.equal(active(), null);
  assert.deepEqual(await s.engine.restore(500, two.id), { restored: 1, kept: true, active: true });
  assert.equal(active(), two.id);

  await put(path.join(s.saves, 'new-slot.sav'), 'x'); await s.engine.backup(500);
  assert.deepEqual(await s.engine.restore(500, one.id), { restored: 1, kept: false, active: false }); // the new slot stays, so this matches no backup
  assert.equal(active(), null);
});

test('when a restore fails after files were replaced, every file goes back', async (t) => {
  const key = 'HKEY_CURRENT_USER/Software/Test Game';
  let fail = false; const imported: string[] = [];
  const registry: RegistryAccess = {
    exists: async () => true,
    export: async (_, file) => { await fs.writeFile(file, 'settings'); },
    import: async (file) => { imported.push(path.basename(file)); if (fail) { fail = false; throw new Error('The registry said no.'); } },
  };
  const s = await setup(t, { reg: [key], registry });
  const a = await put(path.join(s.saves, 'a.sav'), 'a1'), z = await put(path.join(s.saves, 'z.sav'), 'z1');
  await s.engine.init(); await s.engine.backup(500);
  const [one] = await s.snaps();
  assert.equal(one.registry.length, 1);
  await put(a, 'a2'); await fs.rm(z);
  fail = true;
  await assert.rejects(s.engine.restore(500, one.id), /Nothing was changed\. The registry said no/);
  assert.equal(await fs.readFile(a, 'utf8'), 'a2');
  assert.deepEqual(await fs.readdir(s.saves), ['a.sav']); // z was not there before, so it is gone again
  assert.equal(imported.length, 2); // tried, then put back
  await s.engine.restore(500, one.id);
  assert.deepEqual([await fs.readFile(a, 'utf8'), await fs.readFile(z, 'utf8')], ['a1', 'z1']);
});

/** Keeps a file open the way a game can, until the returned function is called. */
async function holdOpen(file: string, share: string): Promise<() => Promise<void>> {
  const ps = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${file}', 'Open', 'ReadWrite', '${share}'); 'open'; [Console]::In.ReadLine(); $f.Close()`]);
  await once(ps.stdout, 'data');
  return async () => { const closed = once(ps, 'exit'); ps.stdin.end('\n'); await closed; };
}

test('restoring while the game runs: replaces everything, or nothing when the game has a save open', async (t) => {
  const s = await setup(t);
  const a = await put(path.join(s.saves, 'a.sav'), 'a1'), z = await put(path.join(s.saves, 'z.sav'), 'z1');
  await s.engine.init(); await s.engine.backup(500);
  const [one] = await s.snaps();
  await put(a, 'a2'); await put(z, 'z2');
  const read = async () => [await fs.readFile(a, 'utf8'), await fs.readFile(z, 'utf8')];
  const before = await fs.readdir(s.saves);

  s.running.add(500);
  assert.equal((await s.engine.previewRestore(500, one.id)).playing, true);
  for (const share of ['None', 'Read', 'ReadWrite', 'ReadWrite, Delete']) {
    const release = await holdOpen(z, share);
    assert.equal(await s.engine.restore(500, one.id, undefined, true), 'in use', share);
    await release();
    assert.deepEqual(await read(), ['a2', 'z2'], share);
    assert.deepEqual(await fs.readdir(s.saves), before, share); // nothing left behind
  }
  assert.ok((await s.snaps()).length <= 2);
  const result = await s.engine.restore(500, one.id, undefined, true);
  assert.ok(result !== 'in use' && result.active);
  assert.deepEqual(await read(), ['a1', 'z1']);
  assert.deepEqual(await fs.readdir(s.saves), before);

  s.running.clear();
  await put(z, 'z3');
  const release = await holdOpen(z, 'Read');
  await assert.rejects(s.engine.restore(500, one.id), /Nothing was changed\. z\.sav is open in another program/);
  await release();
});

test('damaged or tampered backups change nothing', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'good');
  await s.engine.init(); await s.engine.backup(500);
  const [snap] = await s.snaps();
  const stored = path.join(snap.dir, 'files', 'winDocuments', 'Test Game', 'a.sav');
  await put(f, 'current'); await fs.writeFile(stored, 'evil');
  await assert.rejects(s.engine.restore(500, snap.id), /damaged/);
  const json = path.join(snap.dir, 'snapshot.json');
  const data: SnapshotData = JSON.parse(await fs.readFile(json, 'utf8'));
  data.files[0].rel = '../../escape.sav'; await fs.writeFile(json, JSON.stringify(data));
  await assert.rejects(s.engine.restore(500, snap.id), /Unsafe path/);
  assert.equal(await fs.readFile(f, 'utf8'), 'current');
  assert.equal((await s.snaps()).length, 1);
});

test('a restore asks again when the game has started, and install-folder saves wait until it is reinstalled', async (t) => {
  const s = await setup(t, { files: ['<base>/save'] });
  await put(path.join(s.game.installPath, 'save', '1'), 'x');
  await s.engine.init(); await s.engine.backup(500);
  const [snap] = await s.snaps();
  s.running.add(500);
  await assert.rejects(s.engine.restore(500, snap.id), /Test Game has started/);
  s.running.clear();
  await fs.rm(path.join(s.env.steamPath, 'steamapps'), { recursive: true });
  await s.engine.scan();
  assert.equal(s.state().game.installPath, null);                       // still listed, from its backup
  await assert.rejects(s.engine.restore(500, snap.id), /Reinstall the game/);
  // Reinstalled into a different library: the save follows the game.
  const lib = path.join(s.dir, 'NewDrive');
  await put(path.join(s.env.steamPath, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders" { "1" { "path" "${lib.replaceAll('\\', '\\\\')}" } }`);
  const again = await installGame(s.env, 500, 'Test Game', 'Test Game', lib);
  await s.engine.scan(); await s.engine.restore(500, snap.id);
  assert.equal(await fs.readFile(path.join(again.installPath, 'save', '1'), 'utf8'), 'x');
});

test('pruning keeps the newest, pinned and pre-restore backups', async (t) => {
  const s = await setup(t);
  const f = path.join(s.saves, 'a.sav');
  await put(f, 'v0'); await s.engine.init(); await s.engine.backup(500);
  const [first] = await s.snaps();
  await s.engine.pin(500, first.id, true);
  for (let i = 1; i <= 5; i++) { await put(f, `v${i} ${'x'.repeat(i)}`); await s.engine.backup(500); }
  const left = await s.snaps();
  assert.equal(left.length, 4); assert.ok(left.some((x) => x.id === first.id && x.pinned));
  assert.equal(new Set(left.map((x) => x.id)).size, 4);
});

test('a failed backup leaves nothing behind, and crash leftovers are ignored then cleaned', async (t) => {
  const s = await setup(t);
  await put(path.join(s.saves, 'a.sav'), 'x');
  await s.engine.init(); await s.engine.backup(500);
  const dir = path.dirname((await s.snaps())[0].dir);
  await put(path.join(dir, '2020-01-01_00-00-00.partial', 'files', 'junk'));
  assert.equal((await s.snaps()).length, 1);
  const ghost = { root: 'winDocuments', rel: 'Test Game/missing', abs: path.join(s.saves, 'missing'), size: 3, mtimeMs: 1 };
  await assert.rejects(createSnapshot({ backupDir: s.backupDir, game: s.game, located: { files: [ghost], registry: [] }, registry: noRegistry }));
  assert.equal((await fs.readdir(dir)).length, 1);
});

test('missing backup drive gives a clear error', async (t) => {
  const s = await setup(t);
  await put(path.join(s.saves, 'a.sav'), 'x');
  const free = 'QRTUVWXYZ'.split('');
  let letter; for (const l of free) if (!(await fs.access(`${l}:\\`).then(() => true, () => false))) { letter = l; break; }
  await s.engine.init(); s.engine.settings.backupDir = `${letter}:\\Saves`;
  assert.equal((await s.engine.view()).freeBytes, null);
  await assert.rejects(s.engine.backup(500), /not available/);
});

test('auto backup when the game closes, including saves written late; off switch works', async (t) => {
  const s = await setup(t);
  await s.engine.init();
  s.running.add(500); await once(s.engine.watcher, 'started');
  const f = await put(path.join(s.saves, 'a.sav'), 'start');
  const done = once(s.engine, 'auto-backup');
  s.running.clear(); await once(s.engine.watcher, 'exited');
  await put(f, 'final state');
  const [r] = await done;
  assert.equal(r.status, 'created');
  const [snap] = await s.snaps();
  assert.equal(snap.reason, 'auto');
  assert.equal(await fs.readFile(path.join(snap.dir, 'files', 'winDocuments', 'Test Game', 'a.sav'), 'utf8'), 'final state');
  await s.engine.updateSettings({ autoBackup: false });
  let fired = false; s.engine.on('auto-backup', () => { fired = true; });
  s.running.add(500); await once(s.engine.watcher, 'started'); await put(f, 'ignored'); s.running.clear(); await once(s.engine.watcher, 'exited');
  for (const end = Date.now() + 5000; s.state().status !== 'changed' && Date.now() < end;) await new Promise<void>((r2) => { setTimeout(r2, 20); });
  assert.equal(s.state().status, 'changed'); // still shown as needing a backup
  await new Promise<void>((r2) => { setTimeout(r2, 150); });
  assert.equal(fired, false);
});

test('the cards can be in any corner, and nowhere else', async (t) => {
  const s = await setup(t);
  await s.engine.init();
  assert.equal(s.engine.settings.cardCorner, 'top-right');
  await s.engine.updateSettings({ cardCorner: 'bottom-left' });
  await s.engine.updateSettings({ cardCorner: 'middle' as never });
  assert.equal(s.engine.settings.cardCorner, 'bottom-left');
});

test('a game without saves is asked about each time, and never when it has a backup', async (t) => {
  const s = await setup(t);
  await s.engine.init();
  assert.equal(s.engine.askAboutNoSaves(500), 'none');
  assert.equal(s.engine.askAboutNoSaves(500), 'none');
  const u = await setup(t);
  const f = await put(path.join(u.saves, 'a.sav'), 'x');
  await u.engine.init();
  assert.equal(u.engine.askAboutNoSaves(500), null);             // it has saves
  await u.engine.backup(500); await fs.rm(f); await u.engine.scan();
  assert.equal(u.state().status, 'none');
  assert.equal(u.engine.askAboutNoSaves(500), null);             // missing saves have their own warning
});

test('added folders: found, persisted, broad and overlapping ones refused', async (t) => {
  const s = await setup(t, { files: [] });
  const custom = path.join(s.dir, 'Odd Place', 'saves'); await put(path.join(custom, 'z.sav'), 'z');
  await s.engine.init(); assert.equal(s.state().status, 'none');
  await s.engine.addFolder(500, custom);
  assert.equal(s.state().files, 1);
  await s.engine.backup(500); await fs.rm(custom, { recursive: true });
  await s.engine.restore(500, (await s.snaps())[0].id);
  assert.equal(await fs.readFile(path.join(custom, 'z.sav'), 'utf8'), 'z');
  await assert.rejects(s.engine.addFolder(500, s.env.documents), /too general/);
  await assert.rejects(s.engine.addFolder(500, path.join(s.backupDir, 'x')), /overlaps/);
  await assert.rejects(s.engine.changeLocation(path.join(custom, 'b'), false), /own files/);
  await s.engine.removeFolder(500, custom); assert.deepEqual(s.engine.settings.customFolders, {});
});

test('registry saves round-trip through the real registry, foreign keys refused', async (t) => {
  const key = `HKEY_CURRENT_USER\\Software\\GameSaverTest${process.pid}`;
  const reg = (...a: string[]) => execFileSync('reg.exe', a, { stdio: 'pipe' }).toString();
  reg('add', key, '/v', 'Progress', '/d', 'level 9', '/f');
  t.after(() => { try { reg('delete', key, '/f'); } catch { /* already gone */ } });
  const s = await setup(t, { files: [], reg: [key.replaceAll('\\', '/')], registry: realRegistry });
  await s.engine.init(); assert.equal(s.state().registry, 1);
  assert.equal((await s.engine.backup(500)).status, 'created');
  assert.equal((await s.engine.backup(500)).status, 'unchanged');
  reg('delete', key, '/f');
  const [snap] = await s.snaps();
  await s.engine.restore(500, snap.id);
  assert.match(reg('query', key), /level 9/);
  assert.equal(s.state().status, 'ok');
  const file = path.join(snap.dir, 'registry', '0.reg');
  const evil = Buffer.from((await fs.readFile(file, 'utf16le')) + '\r\n[HKEY_CURRENT_USER\\Software\\Elsewhere]\r\n"a"="b"\r\n', 'utf16le');
  await fs.writeFile(file, evil);
  const json = path.join(snap.dir, 'snapshot.json'); const d = JSON.parse(await fs.readFile(json, 'utf8'));
  d.registry[0].sha256 = (await import('node:crypto')).createHash('sha256').update(evil).digest('hex'); await fs.writeFile(json, JSON.stringify(d));
  await assert.rejects(s.engine.restore(500, snap.id), /damaged/);
});

test('registry saves: a changed value under the same key needs a backup', async (t) => {
  const key = `HKEY_CURRENT_USER\\Software\\GameSaverTestChanged${process.pid}`;
  const reg = (...a: string[]) => execFileSync('reg.exe', a, { stdio: 'pipe' }).toString();
  reg('add', key, '/v', 'Progress', '/d', 'level 1', '/f');
  t.after(() => { try { reg('delete', key, '/f'); } catch { /* already gone */ } });
  const s = await setup(t, { files: [], reg: [key.replaceAll('\\', '/')], registry: realRegistry });
  await s.engine.init();
  assert.equal((await s.engine.backupAll()).created, 1); assert.equal(s.state().status, 'ok');
  reg('add', key, '/v', 'Progress', '/d', 'level 2', '/f');
  await s.engine.scan(); assert.equal(s.state().status, 'changed');
  assert.equal((await s.engine.backupAll()).created, 1); assert.equal(s.state().status, 'ok');
});

test('change location: moves and checks everything, merges, keeps unrelated files, is repeatable', async (t) => {
  const s = await setup(t);
  const f = await put(path.join(s.saves, 'a.sav'), 'one'); await s.engine.init(); await s.engine.backup(500);
  await put(f, 'two!'); await s.engine.backup(500);
  await put(path.join(s.backupDir, 'my notes.txt'), 'mine');
  const before = await s.snaps();
  const to = path.join(s.dir, 'New Place');
  assert.deepEqual(await s.engine.planLocation(to), { dir: to, from: s.backupDir, away: null, found: { games: 0, snapshots: 0, bytes: 0 }, games: 1, snapshots: 2, bytes: 7 });
  await fs.cp(path.dirname(before[0].dir), path.join(to, path.basename(path.dirname(before[0].dir))), { recursive: true }); // as if interrupted halfway
  const r = await s.engine.changeLocation(to, true);
  assert.deepEqual(r, { dir: to, moved: 2, leftovers: false });
  const after = await listSnapshots(to, s.game);
  assert.deepEqual(after.map((x) => [x.id, x.files]), before.map((x) => [x.id, x.files]));
  assert.deepEqual(Object.keys(await tree(s.backupDir)), ['my notes.txt']);
  assert.equal(s.state().status, 'ok');
  await s.engine.restore(500, after[1].id); assert.equal(await fs.readFile(f, 'utf8'), 'one');
  const fresh = JSON.parse(await fs.readFile(s.engine.settingsFile, 'utf8')); assert.equal(fresh.backupDir, to);
  await assert.rejects(s.engine.changeLocation(to, true), /already kept/);
  await assert.rejects(s.engine.changeLocation(path.join(to, 'sub'), true), /not inside/);
});

test('change location: a damaged backup stops the move and the old location stays in use', async (t) => {
  const s = await setup(t);
  await put(path.join(s.saves, 'a.sav'), 'one'); await s.engine.init(); await s.engine.backup(500);
  const [snap] = await s.snaps();
  await fs.writeFile(path.join(snap.dir, 'files', 'winDocuments', 'Test Game', 'a.sav'), 'bad');
  await assert.rejects(s.engine.changeLocation(path.join(s.dir, 'N'), true), /still in the old location/);
  assert.equal(s.engine.settings.backupDir, s.backupDir); assert.equal((await s.snaps()).length, 1);
  await s.engine.changeLocation(path.join(s.dir, 'N'), false);          // leaving them behind is allowed
  assert.equal((await s.snaps()).length, 1); assert.equal(s.state().status, 'never');
});

test('default location', () => {
  const env = { winDir: 'C:\\Windows', home: 'C:\\Users\\T' }, gb = 1024 ** 3;
  assert.equal(defaultBackupDir([{ letter: 'C', freeBytes: 900 * gb }, { letter: 'D', freeBytes: 500 * gb }, { letter: 'E', freeBytes: 20 * gb }], env), 'E:\\GameSaves');
  assert.equal(defaultBackupDir([{ letter: 'C', freeBytes: 900 * gb }, { letter: 'D', freeBytes: 5 * gb }, { letter: 'F', freeBytes: 50 * gb }], env), 'F:\\GameSaves');
  assert.equal(defaultBackupDir([{ letter: 'C', freeBytes: 900 * gb }], env), 'C:\\Users\\T\\GameSaves');
});

test('folder names', () => {
  assert.equal(safeFolderName('Ratchet & Clank: Rift/Apart?'), 'Ratchet & Clank Rift Apart');
  assert.equal(safeFolderName('CON'), 'Game CON'); assert.equal(safeFolderName('???'), 'Game');
});

test('progress: scanning reports its steps, and backing up every game is one rising bar', async (t) => {
  const s = await setup(t);
  const second = await installGame(s.env, 600, 'Second', 'Second');
  const db = DB(['<winDocuments>/Test Game']);
  db.games[600] = [{ name: 'Second', primary: true, files: ['<winDocuments>/Second'], registry: [] }];
  await put(path.join(s.dir, 'data', 'save-database.json'), JSON.stringify(db));
  for (let i = 0; i < 20; i++) { await put(path.join(s.saves, `${i}.sav`)); await put(path.join(s.env.documents, second.name, `${i}.sav`)); }
  const seen: Progress[] = [];
  s.engine.on('progress', (p) => seen.push(p));
  await s.engine.init();
  assert.deepEqual([...new Set(seen.map((p) => (p.action === 'scan' ? p.step : p.action)))], ['library', 'games', 'end']);
  assert.equal(must(seen.at(-1)).done, must(seen.at(-1)).total);
  seen.length = 0;
  assert.equal((await s.engine.backupAll()).created, 2);
  const done = seen.map((p) => p.done);
  assert.deepEqual(done, [...done].sort((a, b) => a - b)); // never jumps back
  assert.ok(seen.every((p) => p.total === 2));
  assert.equal(done.at(-1), 2);

  // Only the game that changed is backed up, even when the last scan did not know about the change.
  await put(path.join(s.saves, '0.sav'), 'played again');
  seen.length = 0;
  const r = await s.engine.backupAll();
  assert.equal(r.created, 1); assert.equal(r.unchanged, 1);
  assert.ok(seen.every((p) => p.total === 1));
});

test('a folder named like the game is suggested, and only used when chosen', async (t) => {
  const s = await setup(t, { files: [] });
  const mine = path.join(s.env.documents, 'My Games', 'Test Game™'), unreal = path.join(s.env.localAppData, 'TGProject', 'Saved');
  await put(path.join(mine, 'slot.sav'), 'x', new Date('2024-01-01')); await put(path.join(mine, 'game.log'), 'not a save');
  await put(path.join(s.game.installPath, 'TGProject', 'Binaries', 'Win64', 'a.exe'));
  await put(path.join(unreal, 'SaveGames', 'a.sav'), 'yy', new Date('2024-02-01')); await put(path.join(unreal, 'Logs', 'x.txt'));
  await put(path.join(s.env.roaming, 'Studio', 'test game', 'c.sav'), 'z', new Date('2023-01-01'));
  await put(path.join(s.env.documents, 'Test Game 2', 'no.sav')); await put(path.join(s.env.roaming, 'Test Game', 'only.log'));
  const paths = () => s.state().suggested.map((x) => x.path);
  await s.engine.init();
  assert.deepEqual([s.state().status, s.state().files], ['none', 0]);
  assert.deepEqual(paths(), [path.join(unreal, 'SaveGames'), mine, path.join(s.env.roaming, 'Studio', 'test game')]);
  assert.deepEqual(s.state().suggested[1], { path: mine, files: 1, bytes: 1, changedAt: Date.parse('2024-01-01') });
  assert.equal(s.engine.askAboutNoSaves(500), 'suggested');
  await assert.rejects(s.engine.useSuggestion(500, s.env.documents), /no longer there/);
  await s.engine.hideSuggestion(500, path.join(unreal, 'SaveGames'));
  await s.engine.scan();
  assert.equal(paths().length, 2);
  await s.engine.useSuggestion(500, mine);
  assert.deepEqual([s.state().status, paths()], ['never', []]);
  assert.equal((await s.engine.backup(500)).status, 'created');
});

test('the folder of another game is never suggested', async (t) => {
  const s = await setup(t, { files: ['<winDocuments>/Shared/Twin'] });
  await installGame(s.env, 501, 'Twin', 'Twin');
  await put(path.join(s.env.documents, 'Shared', 'Twin', 'a.sav'));
  await s.engine.init();
  assert.deepEqual(must(s.engine.games.get(501)).suggested, []);
});

test('a registry key of a Unity game is only used when chosen', async (t) => {
  const key = 'HKEY_CURRENT_USER\\Software\\Tiny\\Test Game';
  const registry = { exists: async (k: string) => k === key, export: async (_: string, file: string) => { await put(file, 'volume=1'); }, import: async () => {} };
  const s = await setup(t, { files: [], registry });
  await put(path.join(s.game.installPath, 'Test_Data', 'app.info'), 'Tiny\nTest Game');
  await s.engine.init();
  assert.deepEqual([s.state().status, s.state().suggested], ['none', [{ path: key, files: 0, bytes: 0, changedAt: 0 }]]);
  await s.engine.useSuggestion(500, key);
  assert.deepEqual([s.state().status, s.state().registry, s.state().suggested], ['never', 1, []]);
  assert.equal((await s.engine.backup(500)).status, 'created');
  await s.engine.removeFolder(500, key);
  assert.equal(s.state().status, 'none');
});
