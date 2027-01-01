import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { UpdateState } from '../src/shared/types.ts';
import { Updates } from '../src/main/system/updates.ts';
import type { UpdateSource } from '../src/main/system/updates.ts';

function setup(replace: Partial<UpdateSource> = {}, idle = async () => {}) {
  const log: string[] = [], seen: UpdateState[] = [];
  const events = new EventEmitter();
  const source = Object.assign(events, {
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } }),
    downloadUpdate: async () => { log.push('download'); events.emit('download-progress', { percent: 41.7 }); },
    quitAndInstall: (silent: boolean, runAfter: boolean) => { log.push(`install ${silent} ${runAfter}`); },
  }, replace) as UpdateSource & EventEmitter;
  const updates = new Updates({ source, idle, onChange: (now) => seen.push(now) });
  return { updates, log, seen, events };
}

test('updates: found, downloaded with progress, and installed only once backups are done', async () => {
  const waiting = Promise.withResolvers<void>();
  const { updates, log, seen } = setup({}, () => waiting.promise);
  await updates.check();
  assert.equal(updates.state.status, 'available'); assert.equal(updates.state.version, '2.0.0');
  const done = updates.install();
  await updates.install(); // a second click does nothing
  await new Promise<void>((r) => { setImmediate(r); });
  assert.equal(updates.state.status, 'installing'); assert.deepEqual(log, ['download']);
  assert.ok(seen.some((s) => s.status === 'downloading' && s.percent === 41));
  waiting.resolve();
  await done;
  assert.deepEqual(log, ['download', 'install true true']);
});

test('updates: nothing newer', async () => {
  const { updates, log } = setup({ checkForUpdates: async () => ({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }) });
  await updates.check();
  assert.equal(updates.state.status, 'latest'); assert.equal(updates.state.version, null); assert.ok(updates.state.checkedAt);
  await updates.install();
  assert.deepEqual(log, []);
});

test('updates: a failed check says so and keeps an update found earlier', async () => {
  let online = true;
  const { updates } = setup({ checkForUpdates: async () => { if (!online) throw new Error('offline'); return { isUpdateAvailable: true, updateInfo: { version: '2.0.0' } }; } });
  await updates.check();
  online = false;
  await assert.rejects(updates.check(), /internet/);
  assert.equal(updates.state.status, 'available'); assert.equal(updates.state.version, '2.0.0');
});

test('updates: a failed download or installer can be tried again', async () => {
  const bad = setup({ downloadUpdate: async () => { throw new Error('sha512 checksum mismatch'); } });
  await bad.updates.check();
  await assert.rejects(bad.updates.install(), /download/);
  assert.equal(bad.updates.state.status, 'available'); assert.deepEqual(bad.log, []);

  const { updates, events } = setup({ quitAndInstall: () => { events.emit('error', new Error('blocked')); } });
  await updates.check();
  await assert.rejects(updates.install(), /start the update/);
  assert.equal(updates.state.status, 'available');
});

test('updates: off when running from source', async () => {
  const updates = new Updates({ source: null, idle: async () => {}, onChange: () => assert.fail() });
  await updates.check(); await updates.install();
  assert.equal(updates.state.status, 'off');
});
