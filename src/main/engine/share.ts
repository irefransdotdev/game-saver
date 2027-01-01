// One-file save sharing (.gamesave): gzip of a magic line, header length, JSON header, then every file's bytes in order.
// Shared files come from other people, so nothing in them is trusted: names are data, never paths to extract to.
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { finished, pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { createGunzip, createGzip } from 'node:zlib';
import { isAccountId } from '../steam/accounts.ts';
import { ROOTS, fromPortable, isSafeRegistryKey } from './locate.ts';
import type { GameRef, Snapshot, SnapshotData, StoredFile, StoredKey } from '../../shared/types.ts';
import { errorCode } from '../../shared/errors.ts';

const win = path.win32;
const MAGIC = Buffer.from('GAMESAVER-SHARE-1\n');
const MAX_HEADER = 64 * 1048576;
const MAX_FILES = 200000;
const MAX_BYTES = 20 * 1024 ** 3;
const FAKE_ROOTS = Object.fromEntries(ROOTS.map((r) => [r, `C:\\${r}`]));
const invalid = () => new Error('This is not a valid shared save, or it is damaged.');

interface SharedKey { key: string; sha256: string; size: number }

/** The JSON at the start of a shared file. */
interface ShareHeader extends GameRef {
  version: 1;
  createdAt: number;
  accounts: number[];
  files: StoredFile[];
  registry: SharedKey[];
}

/** snapshot: with `files` already limited to what should be shared. */
export async function exportShare(snapshot: Snapshot, accounts: number[], outFile: string): Promise<void> {
  const regs: SharedKey[] = [];
  for (const r of snapshot.registry) regs.push({ key: r.key, sha256: r.sha256, size: (await fs.stat(win.join(snapshot.dir, 'registry', r.file))).size });
  const header = Buffer.from(JSON.stringify({
    version: 1, appid: snapshot.appid, name: snapshot.name, createdAt: snapshot.createdAt, accounts,
    files: snapshot.files.map(({ root, rel, size, mtimeMs, sha256 }) => ({ root, rel, size, mtimeMs, sha256 })), registry: regs,
  }));
  const length = Buffer.alloc(4); length.writeUInt32LE(header.length);
  const sources = [
    ...snapshot.files.map((f) => ({ ...f, path: win.join(snapshot.dir, 'files', f.root, ...f.rel.split('/')) })),
    ...snapshot.registry.map((r, i) => ({ ...regs[i], path: win.join(snapshot.dir, 'registry', r.file) })),
  ];
  async function* body(): AsyncGenerator<Buffer> {
    yield MAGIC; yield length; yield header;
    for (const s of sources) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(s.path)) { hash.update(chunk); yield chunk; }
      if (hash.digest('hex') !== s.sha256) throw new Error('This backup is damaged, so it cannot be shared.');
    }
  }
  const tmp = `${outFile}.tmp`;
  try {
    await pipeline(Readable.from(body()), createGzip(), createWriteStream(tmp));
    await fs.rename(tmp, outFile);
  } catch (e) { await fs.rm(tmp, { force: true }).catch(() => {}); throw e; }
}

/** Checks every field of a header that could say anything. */
function checkHeader(h: ShareHeader | null): asserts h is ShareHeader {
  const num = (n: unknown, max: number) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max;
  const sha = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  if (h?.version !== 1 || !num(h.appid, 2 ** 32) || !h.appid || typeof h.name !== 'string' || !num(h.createdAt, 8.64e15)) throw invalid();
  if (!Array.isArray(h.files) || !Array.isArray(h.registry) || !Array.isArray(h.accounts) || h.files.length + h.registry.length > MAX_FILES) throw invalid();
  if (h.accounts.length > 1000 || !h.accounts.every(isAccountId)) throw invalid();
  const seen = new Set<string>();
  let total = 0;
  for (const f of h.files) {
    if (!f || typeof f.rel !== 'string' || f.rel.length > 1000 || !num(f.size, MAX_BYTES) || !num(f.mtimeMs, 8.64e15) || !sha(f.sha256) || !ROOTS.includes(f.root)) throw invalid();
    // Names ending in a dot or space, and device names, mean something else to Windows than they appear to.
    if (f.rel.split('/').some((p) => /[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw invalid();
    try { fromPortable(f, FAKE_ROOTS); } catch { throw invalid(); }
    const key = `${f.root}/${f.rel}`.toLowerCase();
    if (seen.has(key)) throw invalid();
    seen.add(key); total += f.size;
  }
  for (const r of h.registry) {
    if (!r || typeof r.key !== 'string' || !isSafeRegistryKey(r.key) || !num(r.size, 16 * 1048576) || !sha(r.sha256)) throw invalid();
    total += r.size;
  }
  if (!h.files.length && !h.registry.length || total > MAX_BYTES) throw invalid();
}

/** Hands out exact byte counts from a stream. */
class Reader {
  #it: AsyncIterator<Buffer>;
  #buf: Buffer = Buffer.alloc(0);
  constructor(stream: AsyncIterable<Buffer>) { this.#it = stream[Symbol.asyncIterator](); }
  async *take(n: number): AsyncGenerator<Buffer> {
    while (n > 0) {
      if (!this.#buf.length) {
        const { value, done } = await this.#it.next();
        if (done) throw invalid();
        this.#buf = value;
      }
      const part = this.#buf.subarray(0, n);
      this.#buf = this.#buf.subarray(part.length);
      n -= part.length;
      yield part;
    }
  }
  async read(n: number): Promise<Buffer> { const parts: Buffer[] = []; for await (const p of this.take(n)) parts.push(p); return Buffer.concat(parts); }
  async atEnd(): Promise<boolean> { return !this.#buf.length && (await this.#it.next()).done === true; }
}

export type SharedData = Omit<SnapshotData, 'version' | 'reason' | 'pinned' | 'createdAt'>;

/**
 * Reads and fully checks a shared file. makeDir(header, totalBytes) returns an empty folder to fill.
 * Returns the snapshot data to write as snapshot.json; the caller discards the folder on failure.
 */
export async function importShare(file: string, makeDir: (header: GameRef, totalBytes: number) => Promise<string>): Promise<SharedData> {
  const source = createReadStream(file);
  const gunzip = createGunzip();
  source.on('error', (e) => gunzip.destroy(e));
  source.pipe(gunzip);
  const reader = new Reader(gunzip);
  try {
    if (!(await reader.read(MAGIC.length)).equals(MAGIC)) throw invalid();
    const length = (await reader.read(4)).readUInt32LE(0);
    if (!length || length > MAX_HEADER) throw invalid();
    const header: ShareHeader | null = JSON.parse((await reader.read(length)).toString('utf8'));
    checkHeader(header);
    const total = [...header.files, ...header.registry].reduce((n, f) => n + f.size, 0);
    const dir = await makeDir(header, total);

    const save = async (target: string, entry: { size: number; sha256: string }) => {
      await fs.mkdir(win.dirname(target), { recursive: true });
      const out = createWriteStream(target, { flags: 'wx' });
      const done = finished(out);
      done.catch(() => {});
      const hash = createHash('sha256');
      try {
        for await (const part of reader.take(entry.size)) { hash.update(part); if (!out.write(part)) await Promise.race([once(out, 'drain'), done]); }
      } finally { out.end(); }
      await done;
      if (hash.digest('hex') !== entry.sha256) throw invalid();
    };
    for (const f of header.files) await save(win.join(dir, 'files', f.root, ...f.rel.split('/')), f);
    const registry: StoredKey[] = [];
    for (const [i, r] of header.registry.entries()) {
      await save(win.join(dir, 'registry', `${i}.reg`), r);
      registry.push({ key: r.key, file: `${i}.reg`, sha256: r.sha256 });
    }
    if (!(await reader.atEnd())) throw invalid();
    return {
      appid: header.appid, name: header.name.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200), originalCreatedAt: header.createdAt, accounts: header.accounts,
      totalBytes: header.files.reduce((n, f) => n + f.size, 0), registry,
      files: header.files.map(({ root, rel, size, mtimeMs, sha256 }) => ({ root, rel, size, mtimeMs, sha256 })),
    };
  } catch (e) {
    if (e instanceof SyntaxError || /^(Z_|ERR_)/.test(errorCode(e))) throw invalid();
    throw e;
  } finally { source.destroy(); gunzip.destroy(); }
}
