// Folders named like a game, for games whose saves are not known. They are only shown: the user decides.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Env, RegistryAccess, SuggestedSave } from '../../shared/types.ts';
import { isInside, isSafeRegistryKey, isTooBroad, unityPlaces } from './locate.ts';
import type { LocateGame } from './locate.ts';

const win = path.win32;
export const MOST = 3; // suggestions per game
const MOST_FILES = 20_000; // more than this is not a save folder
const SAVE_FOLDERS = ['Saved\\SaveGames', 'SaveGames', 'SaveGame', 'SaveData', 'Saves', 'Save', 'Saved', 'Savegames', 'Profiles'];
const SYSTEM = new Set(['microsoft', 'packages', 'temp', 'programs', 'windows', 'nvidia', 'google', 'node_modules', 'my games']);
const TOO_COMMON = new Set(['game', 'games', 'save', 'saves', 'steam', 'common', 'engine', 'launcher', 'client', 'binaries', 'content', 'data', 'temp', 'bin', 'win64']);
const NOT_A_SAVE = /(^|\\)((crashes|crashreportclient|logs?|cache|webcache|shadercache|unity)\\.*|[^\\]*\.(log|dmp)|desktop\.ini|steam_autocloud\.vdf)$/i;

export const same = (s: string) => s.replace(/[™®©]/g, '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export const folders = async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);

/** What is in a folder, or null when it holds nothing that could be a save. Counts only what it can before until. */
export async function measure(dir: string, until = Infinity): Promise<SuggestedSave | null> {
  const found = { path: dir, files: 0, bytes: 0, changedAt: 0 };
  const step = async (at: string): Promise<boolean> => {
    for (const e of await fs.readdir(at, { withFileTypes: true }).catch(() => [])) {
      if (Date.now() > until) return true;
      const p = win.join(at, e.name);
      if (NOT_A_SAVE.test(win.relative(dir, e.isDirectory() ? `${p}\\x` : p))) continue;
      if (e.isDirectory()) { if (!await step(p)) return false; }
      else if (e.isFile()) {
        const st = await fs.stat(p).catch(() => null);
        if (!st?.size) continue;
        found.bytes += st.size; found.changedAt = Math.max(found.changedAt, st.mtimeMs);
        if (++found.files > MOST_FILES) return false;
      }
    }
    return true;
  };
  return await step(dir) && found.files ? found : null;
}

/** Leaves out suggestions that are, hold or are in one of these folders. */
export const without = (list: SuggestedSave[], skip: string[]) => list.filter(({ path: p }) => !skip.some((o) => {
  const [a, b] = [p.toLowerCase(), o.toLowerCase()];
  return a === b || isInside(a, b) || isInside(b, a);
}));

/** The names a game's save folder could have. */
export async function namesOf(game: LocateGame, installPath: string | null | undefined): Promise<Set<string>> {
  const names = [game.name ?? '', win.basename(installPath ?? '')];
  // Unreal games save under the name of their project, which is the folder that holds their Binaries.
  if (installPath) for (const dir of await folders(installPath)) if (!/^engine$/i.test(dir) && (await folders(win.join(installPath, dir))).some((d) => /^binaries$/i.test(d))) names.push(dir);
  return new Set(names.map(same).filter((n) => n.length > 2 && !TOO_COMMON.has(n)));
}

async function namedSaves(game: LocateGame, installPath: string, env: Env, registry: RegistryAccess): Promise<SuggestedSave[]> {
  const names = await namesOf(game, installPath), candidates = new Set<string>();
  const bases = [env.documents && win.join(env.documents, 'My Games'), env.documents, env.savedGames, env.roaming, env.localAppData, env.localLow, env.programData, env.publicDir && win.join(env.publicDir, 'Documents')];
  await Promise.all(bases.filter((b) => b !== null).map(async (base) => {
    await Promise.all((await folders(base)).map(async (name) => {
      if (SYSTEM.has(name.toLowerCase())) return;
      if (names.has(same(name))) { candidates.add(win.join(base, name)); return; }
      for (const sub of await folders(win.join(base, name))) if (names.has(same(sub))) candidates.add(win.join(base, name, sub)); // <company>\<game>
    }));
  }));
  // Only the part that holds the saves, when that is clear.
  const results: SuggestedSave[] = [];
  for (const dir of candidates) {
    let best: SuggestedSave | null = null;
    for (const sub of [...SAVE_FOLDERS, '']) { best = await measure(win.join(dir, sub)); if (best) break; }
    if (best) results.push(best);
  }
  const inGame = [installPath, ...(await folders(installPath)).filter((d) => names.has(same(d))).map((d) => win.join(installPath, d))];
  for (const dir of inGame) for (const sub of SAVE_FOLDERS) { const found = await measure(win.join(dir, sub)); if (found) { results.push(found); break; } }
  const key = (await unityPlaces(game, env))?.key;
  if (key && isSafeRegistryKey(key) && await registry.exists(key)) results.push({ path: key, files: 0, bytes: 0, changedAt: 0 });
  return results;
}

/** byName: also look for folders named like the game. played: folders that changed while the game ran, best first. skip: folders the user said no to, and those of other games and of the backups. */
export async function suggestSaves(game: LocateGame, env: Env, registry: RegistryAccess, skip: string[], played: string[] = [], byName = true): Promise<SuggestedSave[]> {
  if (!game.installPath) return [];
  const results = byName ? await namedSaves(game, game.installPath, env, registry) : [];
  const seen: SuggestedSave[] = [];
  for (const dir of without(played.map((p) => ({ path: p, files: 1, bytes: 0, changedAt: 0 })), skip)) { const found = await measure(dir.path); if (found) seen.push({ ...found, played: true }); }
  const named = without(results, skip).filter((r) => !r.files || !isTooBroad(r.path, env, game)).sort((a, b) => b.changedAt - a.changedAt);
  const first = seen.slice(0, MOST - 1); // one place is kept for a folder named like the game
  return [...first, ...without([...without(named, seen.slice(MOST - 1).map((s) => s.path)), ...seen.slice(MOST - 1)], first.map((s) => s.path))].slice(0, MOST);
}
