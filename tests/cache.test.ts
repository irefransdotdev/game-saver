import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { cacheSize, clearCache, loadLastView, saveLastView } from '../src/main/data/cache.ts';
import { loadManifest } from '../src/main/data/manifest.ts';
import type { GameView, LibraryView } from '../src/shared/types.ts';
import { makeWorld, put } from './helpers.ts';

const view = (games: Partial<GameView>[] = []) => ({ games, warnings: [] }) as unknown as LibraryView;

test('last view: comes back with nothing running, and is ignored when damaged or from another version', async (t) => {
  const { dir } = await makeWorld(t);
  assert.equal(loadLastView(dir, '1'), null);
  await saveLastView(dir, '1', 'S', view([{ appid: 5, running: true }]));
  assert.deepEqual(loadLastView(dir, '1'), { steamPath: 'S', view: view([{ appid: 5, running: false }]) });
  assert.equal(loadLastView(dir, '2'), null);
  await put(path.join(dir, 'last-view.json'), '{"version":"1"');
  assert.equal(loadLastView(dir, '1'), null);
});

test('clearing the cache keeps settings, backups and the save list', async (t) => {
  const { dir } = await makeWorld(t);
  const keep = [path.join(dir, 'settings.json'), path.join(dir, 'save-database.json'), path.join(dir, 'Backups', 'a.sav')];
  for (const f of keep) await put(f, '1234');
  await put(path.join(dir, 'art', '5-header.jpg'), '123456');
  await saveLastView(dir, '1', 'S', view());
  assert.ok(await cacheSize(dir) > 10);
  await clearCache(dir);
  assert.equal(await cacheSize(dir), 4);
  for (const f of keep) assert.equal(await fs.readFile(f, 'utf8'), '1234');
});

test('save list: a fresh download ignores the saved tag, and a failed one keeps the old copy', async (t) => {
  const { dir } = await makeWorld(t);
  const yaml = Array.from({ length: 1100 }, (_, i) => `Game ${i}:\n  steam:\n    id: ${i + 1}\n  files:\n    <base>/s${i}: {}\n`).join('');
  const tags: (string | null)[] = [];
  let broken = false;
  const server = http.createServer((req, res) => {
    tags.push(req.headers['if-none-match'] ?? null);
    if (broken) return res.writeHead(500).end();
    if (req.headers['if-none-match'] === '"a"') return res.writeHead(304).end();
    return res.writeHead(200, { etag: '"a"' }).end(yaml);
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const file = path.join(dir, 'db.json'), url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  assert.equal((await loadManifest(file, { url })).total, 1100);
  assert.equal((await loadManifest(file, { url, force: true })).error, null);
  assert.equal((await loadManifest(file, { url, force: true, fresh: true })).error, null);
  assert.deepEqual(tags, [null, '"a"', null]);
  broken = true;
  const kept = await loadManifest(file, { url, force: true, fresh: true });
  assert.ok(kept.error);
  assert.equal(kept.total, 1100);
});
