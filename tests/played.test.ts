import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { Engine } from '../src/main/engine/engine.ts';
import { savesFromPlaying, searchedFolders } from '../src/main/engine/played.ts';
import { readLastPlayed } from '../src/main/steam/library.ts';
import { suggestSaves } from '../src/main/engine/suggest.ts';
import { installGame, makeWorld, must, noRegistry, put } from './helpers.ts';

const DURING = new Date('2026-05-01T12:00:00Z'), BEFORE = new Date('2026-05-01T09:00:00Z');
const PLAY = { from: +DURING - 36e5, to: +DURING + 36e5, skip: [] as string[] };

test('a save folder is found by what changed while playing, whatever it is called', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 90, 'Some Game', 'Some Game');
  const find = async () => (await savesFromPlaying(game, env, PLAY)).map((s) => s.path);
  // Written at the same time by others, or by the game without being a save.
  for (const f of ['Google/Chrome/a.dat', 'Other App/settings.json', 'Other App/app.log', 'Other App/Cache/save.dat', 'Some Game/config.ini']) await put(path.join(env.localAppData, f), 'x', DURING);
  await put(path.join(env.publicDir, 'Documents', 'Old', 'Saves', 'before.sav'), 'x', BEFORE);
  await put(path.join(game.installPath, 'data.forge'), 'x', DURING);
  assert.deepEqual(await find(), []);
  const odd = path.join(env.publicDir, 'Documents', 'loader', 'Saves', 'UnnamedGame');
  await put(path.join(odd, '0x1.sav'), 'x', DURING);
  assert.deepEqual(await find(), [odd]);
  // Without an extension, one folder per user: the folder of all users is meant.
  const noType = path.join(env.roaming, 'Studio', 'Some Game', 'savedata');
  await put(path.join(noType, '76561199194833618', 'slot1'), 'x', DURING);
  assert.deepEqual(await find(), [noType, odd]);
  assert.deepEqual(await savesFromPlaying(game, env, { ...PLAY, skip: [noType, odd] }), []);
});

test('the contents tell saves apart that look alike', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 91, 'Some Game', 'XYZ');
  await put(path.join(env.localAppData, 'AAA', 'state.dat'), 'nothing special', DURING);
  await put(path.join(env.localAppData, 'BBB', 'state.dat'), Buffer.from('\0\x01Some Game v1', 'utf16le'), DURING);
  await put(path.join(env.localAppData, 'CCC', 'state.dat'), 'GVAS....', DURING);
  const found = (await savesFromPlaying(game, env, PLAY)).map((s) => path.basename(s.path));
  assert.deepEqual(found, ['CCC', 'BBB']); // the type alone proves nothing
  // Nothing else writes in the folder of the game, so there it is enough.
  await put(path.join(game.installPath, 'AAA', 'state.dat'), 'nothing special', DURING);
  assert.ok((await savesFromPlaying(game, env, PLAY)).some((s) => s.path === path.join(game.installPath, 'AAA')));
});

test('after playing, the folder is suggested, remembered and asked about again', async (t) => {
  const w = await makeWorld(t), dataDir = path.join(w.dir, 'data');
  await installGame(w.env, 500, 'Test Game', 'Test Game');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 20000, games: {} }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir }));
  await put(path.join(w.env.roaming, 'Test Game', 'layout.bin'), 'x', BEFORE); // named like the game, but not its saves
  let running = new Set<number>();
  const engine = new Engine({ dataDir, sys: { readSystemEnv: async () => w.env, readRunningApps: async () => running, registry: noRegistry }, pollMs: 60_000, settle: { intervalMs: 20, maxMs: 500 } });
  t.after(() => engine.watcher.stop());
  const play = async (during: () => Promise<unknown>) => {
    running = new Set([500]); await engine.watcher.poll(); await during();
    const done = new Promise<{ status: string }>((r) => { engine.once('auto-backup', r); });
    running = new Set(); await engine.watcher.poll(); return (await done).status;
  };
  const suggested = () => must(engine.games.get(500)).suggested.map((s) => [path.basename(s.path), Boolean(s.played)]);
  const shown: string[] = [];
  engine.on('progress', (p) => { if (p.action !== 'scan') shown.push(p.done === p.total ? 'over' : p.action); });
  await engine.init();
  assert.deepEqual(suggested(), [['Test Game', false]]);
  assert.equal(await play(async () => {}), 'empty');
  await new Promise((r) => { setImmediate(r); });
  assert.deepEqual(shown, ['find', 'find', 'over']); // looking for changed files, then in the known places
  assert.equal(engine.askAboutNoSaves(500), 'suggested');
  const odd = path.join(w.env.localLow, 'Odd', 'saves');
  assert.equal(await play(() => put(path.join(odd, 'one.sav'), 'progress')), 'empty'); // never used by itself
  assert.deepEqual(suggested(), [['saves', true], ['Test Game', false]]);
  assert.equal(engine.askAboutNoSaves(500), 'suggested'); // something new was found
  assert.equal(await play(() => put(path.join(odd, 'one.sav'), 'more')), 'empty');
  assert.equal(engine.askAboutNoSaves(500), 'suggested'); // the same folder, but it is still not backed up
  await fs.utimes(path.join(odd, 'one.sav'), BEFORE, BEFORE);
  assert.equal(await play(async () => {}), 'empty');
  assert.equal(engine.askAboutNoSaves(500), 'suggested'); // it did not save this time, but the folder still waits for an answer
  await engine.updateSettings({ findByName: false });
  assert.equal(await play(() => put(path.join(odd, 'one.sav'), 'again')), 'empty');
  assert.deepEqual(suggested(), [['saves', true]]);
  assert.equal(engine.askAboutNoSaves(500), 'suggested'); // one way of looking is enough
  await engine.updateSettings({ findByName: true });
  await engine.scan();
  assert.equal(suggested().length, 2);
  await engine.useSuggestion(500, odd);
  assert.equal(engine.askAboutNoSaves(500), null); // its save location is known now
  shown.length = 0;
  const before = Date.now();
  assert.equal(await play(() => put(path.join(odd, 'one.sav'), 'even more')), 'created');
  assert.ok(must(must(engine.games.get(500)).playedAt) >= before); // also for a game with saves, and before Steam notes it
  assert.equal(await fs.readFile(path.join(odd, 'one.sav'), 'utf8'), 'even more');
  assert.deepEqual([shown[0], shown.at(-1)], ['backup', 'over']); // from the moment it waits for the game to finish saving
  assert.ok(!shown.includes('find'));
});

test('a scan finds the saves of a game played while the app was closed', async (t) => {
  const w = await makeWorld(t), dataDir = path.join(w.dir, 'data');
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game'), acf = path.join(w.env.steamPath, 'steamapps', 'appmanifest_500.acf');
  const text = await fs.readFile(acf, 'utf8'), times = (played: number, updated: number) => fs.writeFile(acf, text.replace(/}\s*$/, `\t"LastUpdated"\t\t"${updated / 1000}"\n\t"LastPlayed"\t\t"${played / 1000}"\n}\n`));
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, etag: null, checkedAt: Date.now(), total: 20000, games: {} }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir }));
  const engine = new Engine({ dataDir, sys: { readSystemEnv: async () => w.env, readRunningApps: async () => new Set<number>(), registry: noRegistry }, pollMs: 60_000 });
  t.after(() => engine.watcher.stop());
  await engine.init();
  const odd = path.join(w.env.localLow, 'Odd', 'saves');
  await put(path.join(odd, 'one.sav'), 'x', DURING);
  assert.equal(await engine.findSaves(500), 'none'); // never played, as far as Steam knows
  assert.equal(must(engine.games.get(500)).playedAt, 0);
  await times(+BEFORE - 864e5, 0);
  assert.equal(await engine.findSaves(500), 'none'); // it changed a day after that
  assert.equal(must(engine.games.get(500)).playedAt, +BEFORE - 864e5);
  // The update just before playing wrote this, so it is part of the game.
  await put(path.join(game.installPath, 'data', 'level1.sav'), 'x', BEFORE);
  await times(+DURING, +BEFORE + 6e4);
  assert.equal(await engine.findSaves(500), 'suggested');
  const paths = () => must(engine.games.get(500)).suggested.map((s) => s.path);
  assert.deepEqual(paths(), [odd]);
  const named = path.join(w.env.documents, 'Test Game');
  await put(path.join(named, 'x.sav'), 'x', BEFORE); await engine.scan();
  assert.deepEqual(paths(), [odd, named]);
  await engine.updateSettings({ findByPlay: false }); assert.deepEqual(paths(), [named]);
  await engine.updateSettings({ findByName: false }); assert.deepEqual(paths(), []);
  assert.equal(await engine.findSaves(500), 'none');
  await engine.updateSettings({ findByPlay: true }); assert.deepEqual(paths(), [odd]);
  await engine.updateSettings({ findByName: true }); assert.deepEqual(paths(), [odd, named]);
  await fs.rm(named, { recursive: true });
  await engine.hideSuggestion(500, odd);
  assert.equal(await engine.findSaves(500), 'none');
  await put(path.join(game.installPath, 'players', 'mine.sav'), 'x', DURING);
  assert.equal(await engine.findSaves(500), 'suggested');
  const mine = path.join(game.installPath, 'players'), why = async () => must((await engine.view()).games.find((g) => g.appid === 500)).foundBy;
  await engine.useSuggestion(500, mine);
  assert.deepEqual(await why(), { [mine]: 'played' });
  await engine.removeFolder(500, mine); await engine.hideSuggestion(500, mine);
  const own = path.join(w.env.documents, 'Mine');
  await put(path.join(named, 'x.sav'), 'x', BEFORE); await put(path.join(own, 'x.sav'), 'x', BEFORE);
  await engine.scan(); await engine.useSuggestion(500, named); await engine.addFolder(500, own);
  assert.deepEqual(await why(), { [named]: 'name' });
  assert.equal(await engine.findSaves(500), 'saves');
});

test('a folder named like the game keeps its place among others', async (t) => {
  const w = await makeWorld(t), game = await installGame(w.env, 92, 'Some Game', 'Some Game');
  const others = ['a', 'b', 'c'].map((n) => path.join(w.env.roaming, n)), named = path.join(w.env.documents, 'Some Game');
  for (const dir of [...others, named]) await put(path.join(dir, 'x.sav'), 'x');
  const list = async (skip: string[]) => (await suggestSaves(game, w.env, noRegistry, skip, others)).map((s) => s.path);
  assert.deepEqual(await list([]), [others[0], others[1], named]);
  assert.deepEqual(await list([named]), others);
});

test('Steam also knows when uninstalled games were last played', async (t) => {
  const { env } = await makeWorld(t);
  const write = (account: string, steam: string, apps: string) => put(path.join(env.steamPath, 'userdata', account, 'config', 'localconfig.vdf'), `"UserLocalConfigStore"\n{\n"Software"\n{\n"Valve"\n{\n"${steam}"\n{\n"apps"\n{\n${apps}\n}\n}\n}\n}\n}\n`);
  await write('11', 'Steam', '"10" { "LastPlayed" "1700000000" }\n"20" { "LastPlayed" "86400" }\n"30" { "Playtime" "5" }');
  await write('22', 'steam', '"10" { "LastPlayed" "1600000000" }\n"40" { "LastPlayed" "1650000000" }');
  await put(path.join(env.steamPath, 'userdata', '33', 'config', 'localconfig.vdf'), 'broken {');
  assert.deepEqual([...await readLastPlayed(env.steamPath)].sort(), [[10, 1700000000000], [40, 1650000000000]]);
});

test('the folders shown in Settings are the ones searched, and personal folders are not', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 92, 'Some Game', 'Some Game');
  const find = async () => (await savesFromPlaying(game, env, PLAY)).map((s) => s.path);
  for (const d of ['Desktop', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive']) await put(path.join(env.home, d, 'Some Game', 'Saves', 'a.sav'), 'x', DURING);
  assert.deepEqual(await find(), []);
  for (const d of ['Odd Game', 'Backups', '.config', 'node_modules']) await fs.mkdir(path.join(env.home, d), { recursive: true });
  const { folders, games, steam, home } = await searchedFolders(env, [game.installPath], path.join(env.home, 'Backups'));
  assert.deepEqual(folders.filter((f) => path.dirname(f) === path.normalize(env.home)).map((f) => path.basename(f)).filter((n) => !['Documents', 'Saved Games'].includes(n)), ['Odd Game']);
  assert.deepEqual([games, home], [[path.dirname(game.installPath)], path.normalize(env.home)]);
  await put(path.join(env.home, 'Backups', 'Some Game', 'Saves', 'a.sav'), 'x', DURING);
  assert.deepEqual(await savesFromPlaying(game, env, { ...PLAY, skip: [path.join(env.home, 'Backups')] }), []);
  await fs.rm(path.join(env.home, 'Backups'), { recursive: true });
  for (const dir of [...folders.filter((f) => !/saves?$/i.test(f)), path.join(must(steam), '11', '92'), game.installPath]) { // not a real folder of this PC
    const saves = path.join(dir, 'Some Game', 'Saves');
    await put(path.join(saves, 'a.sav'), 'x', DURING);
    assert.equal((await find()).length, 1, `not searched: ${dir}`);
    await fs.rm(saves, { recursive: true });
  }
  assert.equal((await searchedFolders({ ...env, steamPath: null }, [], '')).steam, null);
});
