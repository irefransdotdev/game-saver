import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fromPortable, isSafeRegistryKey, isTooBroad, locateSaves, rootsFor, toPortable } from '../src/main/engine/locate.ts';
import { ACCOUNT, STEAM64, installGame, makeWorld, put } from './helpers.ts';
import type { LocatedSaves, ManifestEntry } from '../src/shared/types.ts';

const rels = (r: LocatedSaves) => r.files.map((f) => `${f.root}/${f.rel}`);
const entry = (files: string[], extra: Partial<ManifestEntry> = {}): ManifestEntry[] => [{ name: 'G', primary: true, files, registry: [], ...extra }];

test('auto-cloud: both account ID forms, patterns, recursion, platform, helper file ignored', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 100, 'G', 'G');
  await put(path.join(env.documents, 'G', STEAM64, 'a.sav'));
  await put(path.join(env.documents, 'G', STEAM64, 'steam_autocloud.vdf'));
  await put(path.join(env.documents, 'G', 'notanid', 'x.sav'));
  await put(path.join(env.savedGames, 'G', ACCOUNT, 'b.sav'));
  await put(path.join(env.savedGames, 'G', ACCOUNT, 'b.log'));
  await put(path.join(env.localAppData, 'G', 'deep', 'er', 'noext'));
  await put(path.join(game.installPath, 'p', 'one.cfg')); await put(path.join(game.installPath, 'p', 'sub', 'two.cfg'));
  await put(path.join(env.roaming, 'G', 'mac.sav'));
  const ufs = { savefiles: {
    0: { root: 'WinMyDocuments', path: 'G/{64BitSteamID}/', pattern: '*' },
    1: { root: 'WinSavedGames', path: 'G/{Steam3AccountId}', pattern: '*.sav', platforms: { 1: 'Windows' } },
    2: { root: 'WinAppDataLocal', path: 'G', pattern: '*.*', recursive: 1 },
    3: { root: 'gameinstall', path: 'p', pattern: '*.cfg' },
    4: { root: 'WinAppDataRoaming', path: 'G', pattern: '*', platforms: { 1: 'MacOS' } },
  } };
  assert.deepEqual(rels(await locateSaves(game, env, { ufs })).sort(), [
    'gameInstall/p/one.cfg', 'localAppData/G/deep/er/noext', `savedGames/G/${ACCOUNT}/b.sav`, `winDocuments/G/${STEAM64}/a.sav`]);
});

test('cloud folder of every account, and files named in remotecache', async (t) => {
  const { env } = await makeWorld(t);
  const game = { appid: 200, name: 'G', installPath: null, aliases: [] };
  const ud = path.join(env.steamPath, 'userdata');
  await put(path.join(ud, '1', '200', 'remote', 's', '1.dat')); await put(path.join(ud, '2', '200', 'remote', '2.dat'));
  await put(path.join(ud, '1', '201', 'remote', 'other-game.dat'));
  await put(path.join(env.documents, 'Odd', 'c.sav'));
  await put(path.join(ud, '1', '200', 'remotecache.vdf'), '"200" { "ChangeNumber" "3" "Odd/c.sav" { "root" "2" } "../../../escape" { "root" "2" } }');
  assert.deepEqual(rels(await locateSaves(game, env)).sort(), ['steamUserdata/1/200/remote/s/1.dat', 'steamUserdata/2/200/remote/2.dat', 'winDocuments/Odd/c.sav']);
});

test('database: placeholders, globs, whole folders, brackets in names, Ubisoft root, extra-ID fallback', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 300, 'G', 'G [x]');
  await put(path.join(game.installPath, 'save', 'a', 'b')); await put(path.join(game.installPath, 'slot1.sav')); await put(path.join(game.installPath, 'game.exe'));
  await put(path.join(env.ubisoftPath, 'savegames', 'guid-1', '2029', '1.save'));
  await put(path.join(env.localLow, 'Dev', 'G', 'x', 'y.es3'));
  const manifest = [...entry(['<base>/SAVE', '<base>/*.sav', '<root>/savegames/<storeUserId>/2029', '<winLocalAppDataLow>/Dev/**/*.es3', '<xdgData>/nope']),
    { name: 'DLC', primary: false, files: ['<base>/game.exe'], registry: [] }];
  assert.deepEqual(rels(await locateSaves(game, env, { manifest })).map((r) => r.toLowerCase()).sort(), ['gameinstall/save/a/b', 'gameinstall/slot1.sav', 'locallow/dev/g/x/y.es3', 'ubisoft/savegames/guid-1/2029/1.save']);
});

test('saves kept outside the official folder are found, and only for the right game', async (t) => {
  const { dir, env } = await makeWorld(t);
  env.cpySaves = path.join(dir, 'CPY_SAVES');
  const primal = await installGame(env, 371660, 'Far Cry Primal', 'Far Cry Primal');
  const rdr = await installGame(env, 2668510, 'Red Dead Redemption', 'Red Dead Redemption');
  const other = await installGame(env, 7, 'Other', 'Other');
  await put(path.join(env.cpySaves, 'UPLAY', '1.save'));
  await put(path.join(primal.installPath, 'bin', 'CPY.ini'), '[Settings]\r\nSavePath=%DEFAULT_CPY_DIR%\r\nUplayID=x\r\n');
  await put(path.join(env.roaming, '.1911', 'Red Dead Redemption', 'profile', 'RDR2SAVE0.SAV'));
  await put(path.join(env.roaming, '.1911', 'Red Dead Redemption', 'title', 'options.xml'));
  await put(path.join(env.roaming, '.1911', 'Red Dead Redemption 2', 'profile', 'no.SAV'));
  await put(path.join(env.roaming, 'GSE Saves', '7', 'playtime.txt'));
  assert.deepEqual(rels(await locateSaves(other, env)), []); // a play-time counter is not a save
  await put(path.join(env.roaming, 'GSE Saves', '7', 'remote', 'a.sav'));
  assert.deepEqual(rels(await locateSaves(primal, env)), ['cpySaves/UPLAY/1.save']);
  assert.deepEqual(rels(await locateSaves(rdr, env)), ['roaming/.1911/Red Dead Redemption/profile/RDR2SAVE0.SAV']);
  assert.deepEqual(rels(await locateSaves(other, env)), ['roaming/GSE Saves/7/remote/a.sav']);
});

test('saves of a replaced Ubisoft loader are found by what the loader says', async (t) => {
  const { env } = await makeWorld(t);
  const loader = Buffer.concat(['\\uPlay\\', 'CODEX\\', 'UnnamedGame'].map((s) => Buffer.from(`${s}\0`, 'utf16le')));
  const saves = path.join(env.publicDir, 'Documents', 'uPlay', 'CODEX', 'Saves');
  await put(path.join(saves, 'UnnamedGame', '0x1.sav')); await put(path.join(saves, 'Named', '0x1.sav'));
  const unnamed = await installGame(env, 911400, 'Creed', 'Creed'), named = await installGame(env, 8, 'N', 'N');
  const official = await installGame(env, 9, 'O', 'O'), escape = await installGame(env, 10, 'E', 'E');
  for (const g of [unnamed, named, escape]) await fs.writeFile(path.join(g.installPath, 'uplay_r1_loader64.dll'), loader);
  await put(path.join(official.installPath, 'uplay_r1_loader64.dll'), 'the real one');
  await put(path.join(named.installPath, 'CODEX.ini'), '[Settings]\r\nGameName="Named"\r\n');
  await put(path.join(escape.installPath, 'CODEX.ini'), '[Settings]\r\nGameName=..\\UnnamedGame\r\n');
  assert.deepEqual(rels(await locateSaves(unnamed, env)), ['public/Documents/uPlay/CODEX/Saves/UnnamedGame/0x1.sav']);
  assert.deepEqual(rels(await locateSaves(named, env)), ['public/Documents/uPlay/CODEX/Saves/Named/0x1.sav']);
  for (const g of [official, escape]) assert.deepEqual(rels(await locateSaves(g, env)), []);
  await put(path.join(env.publicDir, 'Documents', 'Steam', 'CODEX', '9', 'achievements.ini'));
  await put(path.join(env.publicDir, 'Documents', 'Steam', 'RUNE', '9', 'remote', 'a.sav'));
  assert.deepEqual(rels(await locateSaves(official, env)), ['public/Documents/Steam/RUNE/9/remote/a.sav']);
});

test('folders named by app ID are found, without the achievements next to the saves', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 77, 'G', 'G');
  const pub = path.join(env.publicDir, 'Documents');
  const places = [
    [env.roaming, 'SmartSteamEmu'], [env.roaming, 'EMPRESS'], [env.roaming, 'EMPRESS', 'remote'], [pub, 'EMPRESS'], [env.documents, 'SKIDROW'],
    [env.localAppData, 'SKIDROW'], [env.documents, 'Steam', 'TENOKE'], [env.programData, 'Steam', 'RLD!'], [pub, 'CPY_SAVES'],
  ].map((p) => path.join(...p));
  for (const dir of places) for (const f of ['stats/achievements.ini', 'SteamEmu/UserStats/achiev.ini', 'User/Achievements.ini', 'User/stats.bin', 'remote/77/achievements.json', 'playtime.txt']) await put(path.join(dir, '77', f));
  await put(path.join(env.roaming, 'Steam', 'CODEX', '77', 'achievements.ini'));
  assert.deepEqual(rels(await locateSaves(game, env)), []); // nothing here is a save
  for (const dir of places) {
    const save = await put(path.join(dir, '77', 'storage', 'slot1.sav')); await put(path.join(dir, '78', 'other.sav'));
    assert.deepEqual((await locateSaves(game, env)).files.map((f) => f.abs), [save]);
    await fs.rm(save);
  }
  const codex = await put(path.join(env.roaming, 'Steam', 'CODEX', '77', 'remote', 'a.sav'));
  assert.deepEqual((await locateSaves(game, env)).files.map((f) => f.abs), [codex]);
});

test('a save folder moved by the settings in the game is followed', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 78, 'G', 'G');
  const bin = path.join(game.installPath, 'Engine', 'Binaries', 'Win64'), ini = path.join(bin, 'steam_settings', 'configs.user.ini');
  const found = async () => (await locateSaves(game, env)).files.map((f) => f.abs);
  const local = await put(path.join(bin, 'my saves', '78', 'remote', 'a.sav')); await put(path.join(bin, 'my saves', 'readme.txt'));
  const named = await put(path.join(env.roaming, 'Other Saves', '78', 'remote', 'b.sav'));
  await put(ini, '[user::general]\r\nlocal_save_path=./wrong\r\n[user::saves]\r\n# local_save_path=./no\r\nlocal_save_path=./my saves\r\n');
  assert.deepEqual(await found(), [local]);
  await put(ini, '[user::saves]\nlocal_save_path=\nsaves_folder_name=Other Saves\n');
  assert.deepEqual(await found(), [named]);
  await put(ini, '[user::saves]\nsaves_folder_name=..\n');
  assert.deepEqual(await found(), []);
  await put(path.join(bin, 'local_save.txt'), 'my saves\r\n');
  assert.deepEqual(await found(), [local]);
});

test('saves that Windows moved out of Program Files are found', async (t) => {
  const { env } = await makeWorld(t);
  const drive = path.parse(env.winDir).root, installPath = path.join(drive, 'Program Files (x86)', 'Game Saver test', 'Old');
  const game = { appid: 79, name: 'Old', installPath, library: null, aliases: [] };
  const store = path.join(env.localAppData, 'VirtualStore', 'Program Files (x86)', 'Game Saver test', 'Old');
  const save = await put(path.join(store, 'save1.sav')); await put(path.join(store, 'old.log'));
  const r = await locateSaves(game, env, { manifest: entry(['<base>/*.sav']) });
  assert.deepEqual(r.files.map((f) => [f.abs, f.root]), [[save, 'localAppData']]);
  assert.deepEqual((await locateSaves({ ...game, installPath: null }, env, { manifest: entry(['<base>/*.sav']) })).files, []);
});

test('Unity games say themselves where they save', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 80, 'G', 'G');
  const key = 'HKEY_CURRENT_USER\\Software\\Tiny: Studio\\My Game';
  const registry = { exists: async (k: string) => k === key, export: async () => {}, import: async () => {} };
  await put(path.join(game.installPath, 'G_Data', 'app.info'), 'Tiny: Studio\nMy Game');
  const dir = path.join(env.localLow, 'Tiny_ Studio', 'My Game');
  await put(path.join(dir, 'Player.log')); await put(path.join(dir, 'Unity', 'id', 'Analytics', 'values'));
  assert.deepEqual(await locateSaves(game, env, { registry }).then((r) => [r.files, r.registry]), [[], []]); // the registry alone may be settings
  const save = await put(path.join(dir, 'save.dat'));
  const r = await locateSaves(game, env, { registry });
  assert.deepEqual([r.files.map((f) => f.abs), r.registry, r.folders[0].sources], [[save], [key], ['Game files']]);
  assert.deepEqual((await locateSaves(game, env, { registry, manifest: entry(['<winDocuments>/G']) })).files, []); // the database knows better
  await fs.rm(save);
  assert.deepEqual((await locateSaves(game, env, { registry, custom: [key] })).registry, [key]); // chosen by the user
  await put(path.join(game.installPath, 'G_Data', 'app.info'), 'Microsoft\n..');
  await put(path.join(env.localLow, 'Microsoft', 'x.sav'));
  assert.deepEqual((await locateSaves(game, env, { registry })).files, []);
});

test('broad rules are refused', async (t) => {
  const { env } = await makeWorld(t);
  const game = await installGame(env, 400, 'G', 'G');
  await put(path.join(game.installPath, 'game.exe')); await put(path.join(env.documents, 'taxes.pdf'));
  await put(path.join(env.documents, 'private', 'x.sav')); await put(path.join(env.steamPath, 'userdata', '1', '999', 'remote', 'x'));
  const bad = ['<base>', '<base>/**', '<base>/*', '<winDocuments>', '<winDocuments>/*', '<winDocuments>/**/*.sav', '<winDocuments>/<storeUserId>',
    '<home>', '<home>/Documents', '<home>/AppData/Local', '<base>/..', 'C:/', '<root>/userdata', '<root>/userdata/<storeUserId>', '<root>/userdata/<storeUserId>/999/remote'];
  for (const rule of bad) assert.deepEqual(rels(await locateSaves(game, env, { manifest: entry([rule]) })), [], rule);
  const ufs = { savefiles: { 0: { root: 'WinMyDocuments', path: '', pattern: '*', recursive: 1 }, 1: { root: 'gameinstall', path: '.', pattern: '*.*', recursive: 1 } } };
  assert.deepEqual(rels(await locateSaves(game, env, { ufs })), []);
  assert.ok(isTooBroad('D:\\', env, game)); assert.ok(!isTooBroad(path.join(env.documents, 'Game'), env, game));
});

test('portable paths refuse to escape', async (t) => {
  const { env } = await makeWorld(t);
  const roots = rootsFor(env, null);
  const abs = path.join(env.documents, 'A', 'b.sav');
  assert.equal(fromPortable(toPortable(abs, roots), roots), abs);
  assert.deepEqual(toPortable('Z:\\Saves\\x', roots), { root: 'drive_Z', rel: 'Saves/x' });
  for (const rel of ['../x', 'a/../../x', '/x', 'C:/x', 'a\\..\\x', 'a/./b', '', 'x:stream']) assert.throws(() => fromPortable({ root: 'winDocuments', rel }, roots), /Unsafe path/, rel);
  assert.equal(fromPortable({ root: 'gameInstall', rel: 'x' }, roots), null);
  assert.equal(fromPortable({ root: 'constructor', rel: 'x' }, roots), null);
});

test('registry keys', () => {
  for (const k of ['HKEY_CURRENT_USER\\Software\\Dev\\Game', 'HKCU\\Software\\Game']) assert.ok(isSafeRegistryKey(k), k);
  for (const k of ['HKEY_LOCAL_MACHINE\\Software\\X', 'HKCU\\Software', 'HKCU\\Software\\Microsoft\\Windows', 'HKCU\\Software\\Valve', 'HKCU\\Environment']) assert.ok(!isSafeRegistryKey(k), k);
});
