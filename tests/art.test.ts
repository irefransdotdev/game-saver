import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { ArtStore } from '../src/main/steam/art.ts';
import { makeWorld, must, put } from './helpers.ts';

const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(500)]);
async function setup(t: TestContext, reply: (url: string) => Response) {
  const { env, dir } = await makeWorld(t);
  const calls: string[] = [];
  const store = new ArtStore({ steamPath: env.steamPath, cacheDir: path.join(dir, 'art'), fetchFn: async (u) => { calls.push(u); return reply(u); } });
  return { env, store, calls };
}
const api = (url: string) => Response.json({ 5: { data: { header_image: url } } });

test('art: Steam cache is used without going online', async (t) => {
  const { env, store, calls } = await setup(t, () => assert.fail());
  const f = await put(path.join(env.steamPath, 'appcache', 'librarycache', '5', 'abc', 'library_header.jpg'));
  assert.equal(await store.get(5, 'header'), f); assert.equal(calls.length, 0);
});

test('art: downloaded once, even when asked for twice at the same time', async (t) => {
  const { store, calls } = await setup(t, (u) => (u.includes('appdetails') ? api('https://shared.akamai.steamstatic.com/x/header.jpg') : new Response(jpg)));
  const [a, b] = await Promise.all([store.get(5, 'header'), store.get(5, 'header')]);
  assert.equal(a, b); assert.deepEqual(await fs.readFile(must(a)), jpg);
  await store.get(5, 'header'); assert.equal(calls.length, 2);
});

test('art: foreign hosts, non-images and being offline give no image, without hammering', async (t) => {
  const { store, calls } = await setup(t, (u) => (u.includes('appdetails') ? api('https://evil.example/header.jpg') : new Response('<html>'.repeat(50))));
  assert.equal(await store.get(5, 'header'), null);
  const n = calls.length; assert.ok(!calls.some((u) => u.includes('evil')));
  assert.equal(await store.get(5, 'header'), null); assert.equal(calls.length, n);
  const off = await setup(t, () => { throw new Error('offline'); });
  assert.equal(await off.store.get(5, 'hero'), null);
});
