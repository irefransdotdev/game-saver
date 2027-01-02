import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { accountsIn, retarget } from '../src/main/steam/accounts.ts';
import { listSnapshots } from '../src/main/engine/backup.ts';
import { Engine } from '../src/main/engine/engine.ts';
import { installGame, makeWorld, must, noRegistry, put, tree } from './helpers.ts';

const A = 1234567890, B = 1111111111;
const wide = (id: number) => String(76561197960265728n + BigInt(id));
const hex = (id: number) => (76561197960265728n + BigInt(id)).toString(16);
const RULES = ['<winDocuments>/Test Game/<storeUserId>', '<root>/userdata/<storeUserId>/500/remote', '<home>/Saved Games/Test Game', '<winDocuments>/Hex/<storeUserId>'];

async function pc(t: TestContext, accounts: number[], files = RULES) {
  const w = await makeWorld(t);
  const game = await installGame(w.env, 500, 'Test Game', 'Test Game');
  for (const id of accounts) await put(path.join(w.env.steamPath, 'userdata', String(id), 'config', 'localconfig.vdf'), `"UserLocalConfigStore" { "friends" { "PersonaName" "Player ${id}" } }`);
  const dataDir = path.join(w.dir, 'data');
  await put(path.join(dataDir, 'save-database.json'), JSON.stringify({ version: 1, checkedAt: Date.now(), total: 5000, games: { 500: [{ name: 'Test Game', primary: true, files, registry: [] }] } }));
  await put(path.join(dataDir, 'settings.json'), JSON.stringify({ backupDir: w.backupDir, keep: 3 }));
  const sys = { readSystemEnv: async () => w.env, readRunningApps: async () => new Set<number>(), readActiveAccount: async () => accounts.at(-1) ?? null, registry: noRegistry };
  const engine = new Engine({ dataDir, sys });
  t.after(() => engine.watcher.stop());
  return { ...w, game, engine, docs: path.join(w.env.documents, 'Test Game'), remote: (id: number) => path.join(w.env.steamPath, 'userdata', String(id), '500', 'remote'), snaps: () => listSnapshots(w.backupDir, game) };
}

test('account IDs in paths: all three forms, no false matches', () => {
  assert.equal(retarget(`G/${wide(A)}/slot_${A}.sav`, A, B), `G/${wide(B)}/slot_${B}.sav`);
  assert.equal(retarget(`M/${hex(A)}/x`, A, B), `M/${hex(B)}/x`);
  assert.equal(retarget(`M/${hex(A).toUpperCase()}/x`, A, B), `M/${hex(B).toUpperCase()}/x`);
  assert.equal(retarget(`G/9${A}/${A}0/${wide(77)}`, A, B), `G/9${A}/${A}0/${wide(77)}`);
  assert.deepEqual([...accountsIn({ root: 'winDocuments', rel: `G/${A}/1/2024` }, [A, B])], [A]);
  assert.deepEqual([...accountsIn({ root: 'steamUserdata', rel: '42/500/remote/x' }, [])], [42]);
});

test('same PC: one account\'s save restored for another, which is backed up first', async (t) => {
  const s = await pc(t, [A, B]);
  await put(path.join(s.docs, wide(A), 'a.sav'), 'from A'); await put(path.join(s.remote(A), 'c.dat'), 'cloud A');
  await put(path.join(s.docs, wide(B), 'a.sav'), 'B had this'); await put(path.join(s.env.savedGames, 'Test Game', 'shared.cfg'), 'both');
  await s.engine.init(); await s.engine.backup(500);
  const [snap] = await s.snaps();
  const acc = await s.engine.backupAccounts(500, snap.id);
  assert.deepEqual(acc.sources.map((x) => x.id).sort(), [A, B].sort()); assert.equal(acc.active, B);
  assert.equal(must(acc.targets.find((x) => x.id === A)).name, `Player ${A}`);
  await put(path.join(s.docs, wide(B), 'a.sav'), 'B newer');
  const move = { from: A, to: B };
  const p = await s.engine.previewRestore(500, snap.id, move);
  assert.deepEqual([p.files, p.replaces, p.ownerInside], [3, 2, false]);
  await s.engine.restore(500, snap.id, move);
  assert.equal(await fs.readFile(path.join(s.docs, wide(B), 'a.sav'), 'utf8'), 'from A');
  assert.equal(await fs.readFile(path.join(s.remote(B), 'c.dat'), 'utf8'), 'cloud A');
  assert.equal(await fs.readFile(path.join(s.docs, wide(A), 'a.sav'), 'utf8'), 'from A');
  const safety = (await s.snaps()).find((x) => x.reason === 'pre-restore');
  await s.engine.restore(500, must(safety).id);
  assert.equal(await fs.readFile(path.join(s.docs, wide(B), 'a.sav'), 'utf8'), 'B newer');
  await assert.rejects(s.engine.restore(500, snap.id, { from: A, to: 12345 }), /signed in/);
});

test('two PCs: shared file carries one account only, and lands under the friend\'s account', async (t) => {
  const me = await pc(t, [A, 777]), friend = await pc(t, [B]);
  await put(path.join(me.docs, wide(A), 'ünï 存档.sav'), Buffer.alloc(200000, 5), new Date(1798777123456)); await put(path.join(me.docs, wide(A), 'empty'), '');
  await put(path.join(me.docs, wide(777), 'private.sav'), 'not yours'); await put(path.join(me.env.documents, 'Hex', hex(A), 'h'), wide(A));
  await me.engine.init(); await me.engine.backup(500);
  const [snap] = await me.snaps();
  const file = path.join(me.dir, 'x.gamesave');
  await assert.rejects(me.engine.share(500, snap.id, undefined, file), /whose saves/);
  await me.engine.share(500, snap.id, A, file);
  const sent = gunzipSync(await fs.readFile(file)), start = MAGIC.length + 4;
  const header = JSON.parse(sent.toString('utf8', start, start + sent.readUInt32LE(MAGIC.length)));
  assert.ok(!sent.includes('private')); assert.deepEqual(header.accounts, [A]);
  for (const f of header.files) assert.ok(!f.rel.includes('777') && !f.rel.includes(wide(777)) && !f.rel.includes(hex(777)), f.rel); // names only: a date may hold 777 by chance

  await friend.engine.init();
  const got = await friend.engine.importFile(file);
  assert.equal(got.appid, 500);
  assert.deepEqual(await tree(friend.env.documents), {});              // importing alone restores nothing
  const [imported] = await friend.snaps();
  assert.equal(imported.reason, 'imported');
  assert.equal((await friend.engine.previewRestore(500, got.id, { from: A, to: B })).ownerInside, true);
  await friend.engine.restore(500, got.id, { from: A, to: B });
  assert.deepEqual((await fs.readFile(path.join(friend.docs, wide(B), 'ünï 存档.sav'))).length, 200000);
  assert.ok(await fs.stat(path.join(friend.env.documents, 'Hex', hex(B), 'h')));
  for (let i = 0; i < 5; i++) { await put(path.join(friend.docs, wide(B), 'n'), 'x'.repeat(i + 1)); await friend.engine.backup(500); }
  assert.ok((await friend.snaps()).some((x) => x.id === got.id));       // never pruned
});

// --- hostile or broken files ---

const MAGIC = 'GAMESAVER-SHARE-1\n';
const sha = async (b: Buffer) => (await import('node:crypto')).createHash('sha256').update(b).digest('hex');
/** Loose on purpose: the tests put wrong values in it. */
interface Header { appid: unknown; registry: { key: string; size: number; sha256: string }[]; files: { root: string; rel: string; size: number; mtimeMs: number; sha256: string }[]; [key: string]: unknown }

async function forge(change: (h: Header) => void = () => {}, body = Buffer.from('evil')) {
  const h: Header = { version: 1, appid: 500, name: 'Test Game', createdAt: 1, accounts: [A], registry: [], files: [{ root: 'winDocuments', rel: `Test Game/${wide(A)}/a.sav`, size: body.length, mtimeMs: 1, sha256: await sha(body) }] };
  change(h);
  const j = Buffer.from(JSON.stringify(h)); const n = Buffer.alloc(4); n.writeUInt32LE(j.length);
  return gzipSync(Buffer.concat([Buffer.from(MAGIC), n, j, body]));
}

test('shared files cannot write outside the game\'s save places', async (t) => {
  const s = await pc(t, [B]); await s.engine.init();
  const f = path.join(s.dir, 'in.gamesave');
  await fs.writeFile(f, await forge((h) => { h.files[0].root = 'roaming'; h.files[0].rel = 'Microsoft/Windows/Start Menu/Programs/Startup/evil.exe'; }));
  const got = await s.engine.importFile(f);
  await assert.rejects(s.engine.restore(500, got.id), /outside the places/);
  await assert.rejects(s.engine.previewRestore(500, got.id), /outside the places/);
  assert.deepEqual(await tree(s.env.roaming), {});
  await fs.writeFile(f, await forge((h) => { h.registry = [{ key: 'HKEY_CURRENT_USER\\Software\\Other App', size: 0, sha256: h.files[0].sha256 }]; h.registry[0].size = 0; }));
  await assert.rejects(s.engine.importFile(f), /not a valid/);
});

test('malformed shared files are refused and leave nothing behind', async (t) => {
  const s = await pc(t, [B]); await s.engine.init();
  const f = path.join(s.dir, 'in.gamesave'); const good = await forge();
  const bad = {
    text: Buffer.from('hello'), empty: Buffer.alloc(0), 'other gzip': gzipSync('x'), truncated: good.subarray(0, good.length - 12),
    'extra data': gzipSync(Buffer.concat([gunzipSync(good), Buffer.from('more')])),
    traversal: await forge((h) => { h.files[0].rel = '../../x'; }), absolute: await forge((h) => { h.files[0].rel = 'C:/x'; }),
    'drive root': await forge((h) => { h.files[0].root = 'drive_C'; }), 'odd root': await forge((h) => { h.files[0].root = '__proto__'; }),
    device: await forge((h) => { h.files[0].rel = 'a/NUL.txt'; }), 'trailing dot': await forge((h) => { h.files[0].rel = 'a./b'; }),
    stream: await forge((h) => { h.files[0].rel = 'a/b:c'; }), 'wrong hash': await forge((h) => { h.files[0].sha256 = '0'.repeat(64); }),
    duplicate: await forge((h) => { h.files.push({ ...h.files[0], rel: h.files[0].rel.toUpperCase() }); }), 'huge size': await forge((h) => { h.files[0].size = 1e15; }),
    'bad appid': await forge((h) => { h.appid = '../1'; }), 'system key': await forge((h) => { h.registry = [{ key: 'HKEY_LOCAL_MACHINE\\Software\\X', size: 1, sha256: h.files[0].sha256 }]; }),
  };
  for (const [name, data] of Object.entries(bad)) {
    await fs.writeFile(f, data);
    await assert.rejects(s.engine.importFile(f), /not a valid shared save/, name);
  }
  assert.deepEqual(await tree(s.backupDir), {});
  await fs.writeFile(f, good); await s.engine.importFile(f);            // the untouched version is fine
});

test('a save kept in the CPY folder can be shared, but only lands where the other copy uses that folder too', async (t) => {
  const ini = '[Settings]\r\nSavePath=%DEFAULT_CPY_DIR%\r\nUplayID=x\r\n';
  const me = await pc(t, [A]), friend = await pc(t, [B]), other = await pc(t, [B]);
  for (const p of [me, friend, other]) p.env.cpySaves = path.join(p.dir, 'CPY_SAVES');
  for (const p of [me, friend]) await put(path.join(p.game.installPath, 'bin', 'CPY.ini'), ini);
  await put(path.join(must(me.env.cpySaves), 'UPLAY', '1.save'), 'progress');
  for (const p of [me, friend, other]) await p.engine.init();
  await me.engine.backup(500);
  const file = path.join(me.dir, 'x.gamesave');
  await me.engine.share(500, (await me.snaps())[0].id, undefined, file);
  await friend.engine.restore(500, (await friend.engine.importFile(file)).id);
  assert.equal(await fs.readFile(path.join(must(friend.env.cpySaves), 'UPLAY', '1.save'), 'utf8'), 'progress');
  const { id } = await other.engine.importFile(file);
  await assert.rejects(other.engine.restore(500, id));
  await assert.rejects(fs.access(must(other.env.cpySaves)));
});
