import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { decodeShard, readAppInfo } from '../src/main/steam/appinfo.ts';
import { buildIndex } from '../src/main/data/manifest.ts';
import { readInstalledGames, readRememberedIds, rememberedGames } from '../src/main/steam/library.ts';
import { parseRunning, readRunningApps, readRunningAppsSlowly } from '../src/main/system/windows.ts';
import { getObject, getText, parseVdf } from '../src/main/steam/vdf.ts';
import type { AppInfo } from '../src/main/steam/appinfo.ts';
import { encodeShard, installGame, makeWorld, must, put } from './helpers.ts';

test('vdf: nesting, escapes, comments, damage', () => {
  const a = getObject(parseVdf('"a"\n{\n // note\n "path" "C:\\\\Games" "q" "say \\"hi\\"" "b" { "c" "1" } }'), 'A');
  assert.equal(a.path, 'C:\\Games');
  assert.equal(a.q, 'say "hi"');
  assert.equal(getText(getObject(a, 'b'), 'c'), '1');
  assert.throws(() => parseVdf('"a" { "b" "1"'));
  assert.throws(() => parseVdf('"a" "unterminated'));
});

test('appinfo: decodes, rejects tampered apps and unknown formats', async (t) => {
  const shard = encodeShard({ 7001: { appid: 7001, common: { name: 'One', type: 'Game' } }, 7002: { appid: 7002, common: { name: 'Two' } } });
  assert.equal(getText(getObject(decodeShard(shard).apps.get(7001), 'common'), 'name'), 'One');
  const bad = Buffer.from(shard); bad[bad.length - 4] ^= 0xff;
  const r = decodeShard(bad);
  assert.equal(r.failed, 1); assert.ok(r.apps.has(7001)); assert.ok(!r.apps.has(7002));
  assert.throws(() => decodeShard(Buffer.alloc(100)));
  const { env } = await makeWorld(t);
  assert.match(must((await readAppInfo(env.steamPath)).warning), /different Steam version/);
});

test('steam: several libraries, missing drive, tools hidden, redirected app merged, remembered games', async (t) => {
  const { env, dir } = await makeWorld(t);
  const lib = path.join(dir, 'Lib2');
  const esc = (s: string) => s.replaceAll('\\', '\\\\');
  await put(path.join(env.steamPath, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" "${esc(env.steamPath)}" } "1" { "path" "${esc(lib)}" "apps" { "50" "0" "11" "5" } } "2" { "path" "Q:\\\\Gone" } }`);
  await installGame(env, 10, 'Main', 'Main'); await installGame(env, 11, 'Multi', 'Main');
  await installGame(env, 14, 'Sequel', 'Sequel');
  await installGame(env, 12, 'Redist', 'Redist'); await installGame(env, 13, 'Other', 'Other', lib);
  await fs.mkdir(path.join(env.steamPath, 'userdata', '123', '51'), { recursive: true });
  const app = (a: Partial<AppInfo>): AppInfo => ({ name: '', type: '', ...a });
  const info = new Map([[11, app({ ufs: { appidredirect: 10 } })], [14, app({ ufs: { appidredirect: 10 } })], [12, app({ type: 'tool' })], [13, app({ name: 'Other™  Game' })], [50, app({ type: 'game', name: 'Gone' })], [51, app({ type: 'config' })]]);
  const games = await readInstalledGames(env.steamPath, info);
  assert.deepEqual(games.map((g) => [g.appid, g.name, g.aliases]), [[10, 'Main', [11]], [13, 'Other Game', []], [14, 'Sequel', []]]);
  assert.deepEqual(rememberedGames(await readRememberedIds(env.steamPath), info, {}, games).map((g) => g.appid), [50]);
});

test('manifest: keeps saves, drops config-only and other stores, indexes extra IDs', () => {
  const { games, total } = buildIndex(`---
"Quote: Game":
  files:
    "<base>/saves":
      tags:
        - save
    "<base>/cfg":
      tags:
        - config
    "<home>/untagged": {}
    "C:/Xbox/<storeUserId>":
      tags:
        - save
      when:
        - os: windows
          store: microsoft
  id:
    steamExtra:
      - 6
  registry:
    HKEY_CURRENT_USER/Software/Quote:
      tags:
        - save
  steam:
    id: 5
No Steam:
  files:
    a: {}
`);
  assert.equal(total, 2);
  assert.deepEqual(games[5], [{ name: 'Quote: Game', files: ['<base>/saves', '<home>/untagged'], registry: ['HKEY_CURRENT_USER/Software/Quote'], primary: true }]);
  assert.equal(games[6][0].primary, false);
});

test('running flags', () => {
  const key = 'HKEY_CURRENT_USER\\Software\\Valve\\Steam\\Apps\\';
  assert.deepEqual([...parseRunning(`\r\n${key}10\r\n    Running    REG_DWORD    0x1\r\n\r\n${key}20\r\n    Running    REG_DWORD    0x0\r\n\r\nEnd of search: 2 match(es) found.`)], [10]);
});

test('running games: the fast and slow ways agree on this PC', async () => {
  const slow = await readRunningAppsSlowly();
  const fast = await readRunningApps([...slow, 1, 2]);
  assert.deepEqual([...fast].sort(), [...slow].sort());
});
