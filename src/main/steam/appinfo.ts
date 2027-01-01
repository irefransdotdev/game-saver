// Decoder for Steam's split app cache: appcache/appinfo/appinfo_XX.vdf
//
// Layout (little endian), worked out from real files and confirmed by the embedded checksums:
//   0  u32 magic 0x0756442A   4 u32 universe   8 u32 shard   12 u32 shard count
//   16 u32 app count   20 u32 index bytes   24 u32 string count   28 u32 string bytes   32 u32 blob bytes
//   36 8 bytes (unknown)
//   44 index: 80 bytes per app, beginning u32 appid, u32 blob offset, u32 blob size
//      string table: NUL-terminated keys
//      blobs: 20-byte SHA-1 of the rest, then binary KeyValues whose keys index the string table
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getObject, getText, isObject } from './vdf.ts';
import type { VdfObject } from './vdf.ts';

/** What Steam knows about one app. ufs holds its cloud save rules. */
export interface AppInfo { name: string; type: string; ufs?: VdfObject }
export type AppInfoMap = Map<number, AppInfo>;
export interface AppInfoResult { apps: AppInfoMap; warning: string | null }

const MAGIC = 0x0756442a;
const HEADER = 44;
const ENTRY = 80;

export function decodeShard(b: Buffer): { apps: Map<number, VdfObject>; failed: number } {
  const apps = new Map<number, VdfObject>();
  let failed = 0;
  if (b.length < HEADER || b.readUInt32LE(0) !== MAGIC) throw new Error('Unknown appinfo format');
  const count = b.readUInt32LE(16);
  const indexBytes = b.readUInt32LE(20);
  const stringCount = b.readUInt32LE(24);
  const stringBytes = b.readUInt32LE(28);
  const blobBytes = b.readUInt32LE(32);
  const blobBase = HEADER + indexBytes + stringBytes;
  if (blobBase + blobBytes !== b.length || indexBytes !== count * ENTRY) throw new Error('Damaged appinfo file');

  const strings: string[] = [];
  let p = HEADER + indexBytes;
  for (let i = 0; i < stringCount; i++) {
    const end = b.indexOf(0, p);
    strings.push(b.toString('utf8', p, end));
    p = end + 1;
  }

  for (let i = 0; i < count; i++) {
    const e = HEADER + i * ENTRY;
    const appid = b.readUInt32LE(e);
    const start = blobBase + b.readUInt32LE(e + 4);
    const end = start + b.readUInt32LE(e + 8);
    const body = b.subarray(start + 20, end);
    if (!createHash('sha1').update(body).digest().equals(b.subarray(start, start + 20))) { failed++; continue; }
    try { apps.set(appid, getObject(decodeBinary(body, strings), 'appinfo')); } catch { failed++; }
  }
  return { apps, failed };
}

function decodeBinary(b: Buffer, strings: string[]): VdfObject {
  let q = 0;
  const text = () => {
    const end = b.indexOf(0, q);
    const s = b.toString('utf8', q, end);
    q = end + 1;
    return s;
  };
  const object = (): VdfObject => {
    const out: VdfObject = Object.create(null);
    for (;;) {
      const type = b[q++];
      if (type === 8) return out;
      if (type === undefined) throw new Error('Truncated app data');
      const key = strings[b.readUInt32LE(q)];
      q += 4;
      if (key === undefined) throw new Error('Bad key index');
      switch (type) {
        case 0: out[key] = object(); break;
        case 1: out[key] = text(); break;
        case 2: out[key] = b.readInt32LE(q); q += 4; break;
        case 3: out[key] = b.readFloatLE(q); q += 4; break;
        case 7: out[key] = String(b.readBigUInt64LE(q)); q += 8; break;
        default: throw new Error(`Unknown value type ${type}`);
      }
    }
  };
  return object();
}

/** Returns { apps: Map(appid -> {name, type, ufs}), warning } for every app Steam has cached. */
export async function readAppInfo(steamPath: string): Promise<AppInfoResult> {
  const dir = path.join(steamPath, 'appcache', 'appinfo');
  const apps: AppInfoMap = new Map();
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter((f) => /^appinfo_[0-9a-f]{2}\.vdf$/i.test(f));
  } catch {
    return { apps, warning: "Steam's own cloud rules could not be read (different Steam version). Using the other sources." };
  }
  let failed = 0;
  for (const file of files) {
    try {
      const shard = decodeShard(await fs.readFile(path.join(dir, file)));
      failed += shard.failed;
      for (const [id, info] of shard.apps) {
        const common = getObject(info, 'common');
        apps.set(id, { name: getText(common, 'name'), type: getText(common, 'type').toLowerCase(), ufs: isObject(info.ufs) ? info.ufs : undefined });
      }
    } catch { failed++; }
  }
  return { apps, warning: failed ? `${failed} entries in Steam's app cache could not be read.` : null };
}
