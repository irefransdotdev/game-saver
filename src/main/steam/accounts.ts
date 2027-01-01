// Steam accounts on this PC, and moving a save's paths from one account to another.
// An account appears in paths as its short ID (1234567890), 64-bit ID (7656...) or that number in hex (1100001...).
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getObject, getText, parseVdf } from './vdf.ts';
import type { Account, PortablePath } from '../../shared/types.ts';

const BASE = 76561197960265728n;
const MAX = 2 ** 32;

export const isAccountId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0 && id < MAX;
const wide = (id: number) => BASE + BigInt(id);
const toShort = (n: bigint) => { const id = Number(n - BASE); return isAccountId(id) ? id : null; };
const shortRe = (id: number) => new RegExp(`(?<!\\d)${id}(?!\\d)`, 'g');
const WIDE = /(?<!\d)7656119\d{10}(?!\d)/g;
const HEX = /(?<![0-9a-f])1100001[0-9a-f]{8}(?![0-9a-f])/gi;

/** [{ id, name }] for every account that has signed in on this PC. */
export async function listAccounts(steamPath: string): Promise<Account[]> {
  const names = new Map<number, string>();
  const dir = path.join(steamPath, 'userdata');
  for (const d of await fs.readdir(dir).catch(() => [])) {
    const id = /^\d+$/.test(d) ? Number(d) : 0;
    if (!isAccountId(id)) continue;
    let name = '';
    try { name = getText(getObject(getObject(parseVdf(await fs.readFile(path.join(dir, d, 'config', 'localconfig.vdf'), 'utf8')), 'UserLocalConfigStore'), 'friends'), 'PersonaName'); } catch { /* name is optional */ }
    names.set(id, name);
  }
  try {
    const users = getObject(parseVdf(await fs.readFile(path.join(steamPath, 'config', 'loginusers.vdf'), 'utf8')), 'users');
    for (const [wideId, u] of Object.entries(users)) {
      const id = /^\d{17}$/.test(wideId) ? toShort(BigInt(wideId)) : null;
      if (id) names.set(id, getText(u, 'PersonaName') || names.get(id) || '');
    }
  } catch { /* optional source */ }
  return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Accounts named in one file's location. `known` is needed for short IDs, which look like any other number. */
export function accountsIn(file: PortablePath, known: Iterable<number>): Set<number> {
  const ids = new Set<number | null>();
  const text = `${file.rel}`;
  for (const m of text.match(WIDE) ?? []) ids.add(toShort(BigInt(m)));
  for (const m of text.match(HEX) ?? []) ids.add(toShort(BigInt(`0x${m}`)));
  if (file.root === 'steamUserdata') ids.add(Number(text.split('/')[0]));
  for (const id of known) if (text.search(shortRe(id)) !== -1) ids.add(id);
  return new Set([...ids].filter(isAccountId));
}

/** Every account whose saves are in a snapshot. */
export function snapshotAccounts(snapshot: { files: PortablePath[]; accounts?: number[] }, localIds: number[] = []): number[] {
  const known = new Set<number>([...localIds, ...(snapshot.accounts ?? [])]);
  for (const f of snapshot.files) for (const id of accountsIn(f, [])) known.add(id);
  const found = new Set<number>();
  for (const f of snapshot.files) for (const id of accountsIn(f, known)) found.add(id);
  return [...found];
}

/** Keeps one account's files plus files that belong to no account. */
export function filesOfAccount<T extends PortablePath>(snapshot: { files: T[] }, account: number, all: Iterable<number>): T[] {
  return snapshot.files.filter((f) => { const ids = accountsIn(f, all); return !ids.size || ids.has(account); });
}

export function retarget(rel: string, from: number, to: number): string {
  return rel
    .replace(WIDE, (m) => (BigInt(m) === wide(from) ? String(wide(to)) : m))
    .replace(HEX, (m) => {
      if (BigInt(`0x${m}`) !== wide(from)) return m;
      const hex = wide(to).toString(16);
      return m === m.toUpperCase() ? hex.toUpperCase() : hex;
    })
    .replace(shortRe(from), String(to));
}

/** Looks for the account's ID inside the files. Finding it suggests the game checks who owns the save. */
export async function mentionsAccount(paths: string[], id: number, maxBytes = 150 * 1048576): Promise<boolean> {
  const le = Buffer.alloc(8); le.writeBigUInt64LE(wide(id));
  const needles = [le, Buffer.from(String(wide(id))), Buffer.from(String(wide(id)), 'utf16le')];
  const overlap = Math.max(...needles.map((n) => n.length)) - 1;
  let left = maxBytes;
  for (const p of paths) {
    let tail: Buffer = Buffer.alloc(0);
    for await (const chunk of createReadStream(p, { highWaterMark: 1 << 20 })) {
      const b = Buffer.concat([tail, chunk]);
      if (needles.some((n) => b.includes(n))) return true;
      tail = b.subarray(-overlap);
      left -= chunk.length;
      if (left <= 0) return false;
    }
  }
  return false;
}
