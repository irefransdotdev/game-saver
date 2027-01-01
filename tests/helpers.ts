import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { VdfObject } from '../src/main/steam/vdf.ts';
import type { Env, Game, RegistryAccess } from '../src/shared/types.ts';

/** Like the real one, with every folder present. */
export type TestEnv = Record<Exclude<keyof Env, 'cpySaves'>, string> & { cpySaves?: string };
export interface World { dir: string; env: TestEnv; backupDir: string }

/** For a value the test relies on being there. */
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected a value');
  return value;
}

export const ACCOUNT = '1234567890';
export const STEAM64 = '76561199194833618';

export async function makeWorld(t: TestContext): Promise<World> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-saver-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'Users', 'Tester');
  const env: TestEnv = {
    home, userName: 'Tester', documents: path.join(home, 'Documents'), savedGames: path.join(home, 'Saved Games'),
    localAppData: path.join(home, 'AppData', 'Local'), localLow: path.join(home, 'AppData', 'LocalLow'),
    roaming: path.join(home, 'AppData', 'Roaming'), programData: path.join(dir, 'ProgramData'),
    publicDir: path.join(dir, 'Users', 'Public'), winDir: path.join(dir, 'Windows'),
    steamPath: path.join(dir, 'Steam'), ubisoftPath: path.join(dir, 'Ubisoft'),
  };
  for (const [k, p] of Object.entries(env)) if (k !== 'userName') await fs.mkdir(p, { recursive: true });
  return { dir, env, backupDir: path.join(dir, 'Backups') };
}

export async function put(file: string, content: string | Buffer = 'data', mtime?: Date): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  if (mtime) await fs.utimes(file, mtime, mtime);
  return file;
}

export async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const p = path.join(e.parentPath, e.name);
    out[path.relative(dir, p)] = createHash('sha256').update(await fs.readFile(p)).digest('hex');
  }
  return out;
}

export async function installGame(env: TestEnv, appid: number, name: string, installdir: string, library = env.steamPath): Promise<Game & { installPath: string }> {
  await put(path.join(library, 'steamapps', `appmanifest_${appid}.acf`), `"AppState"\n{\n\t"appid"\t\t"${appid}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${installdir}"\n}\n`);
  const installPath = path.join(library, 'steamapps', 'common', installdir);
  await fs.mkdir(installPath, { recursive: true });
  return { appid, name, installPath, library, aliases: [] };
}

/** Builds a shard in Steam's format: { appid: appinfoObject } */
export function encodeShard(apps: Record<number, VdfObject>): Buffer {
  const strings: string[] = [];
  const idx = (s: string) => { let i = strings.indexOf(s); if (i < 0) i = strings.push(s) - 1; return i; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  const body = (o: VdfObject): Buffer => Buffer.concat([...Object.entries(o).map(([k, v]) => {
    if (typeof v === 'object') return Buffer.concat([Buffer.from([0]), u32(idx(k)), body(v)]);
    if (typeof v === 'number') return Buffer.concat([Buffer.from([2]), u32(idx(k)), u32(v)]);
    return Buffer.concat([Buffer.from([1]), u32(idx(k)), Buffer.from(`${v}\0`)]);
  }), Buffer.from([8])]);
  const blobs: Buffer[] = [], index: Buffer[] = [];
  let off = 0;
  for (const [id, info] of Object.entries(apps)) {
    const b = body({ appinfo: info });
    const blob = Buffer.concat([createHash('sha1').update(b).digest(), b]);
    const e = Buffer.alloc(80);
    e.writeUInt32LE(Number(id), 0); e.writeUInt32LE(off, 4); e.writeUInt32LE(blob.length, 8);
    index.push(e); blobs.push(blob); off += blob.length;
  }
  const st = Buffer.from(strings.map((s) => `${s}\0`).join(''));
  const h = Buffer.alloc(44);
  [0x0756442a, 1, 0, 256, index.length, index.length * 80, strings.length, st.length, off].forEach((n, i) => h.writeUInt32LE(n, i * 4));
  return Buffer.concat([h, ...index, st, ...blobs]);
}

export const noRegistry: RegistryAccess = { exists: async () => false, export: async () => {}, import: async () => {} };
