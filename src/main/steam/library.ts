// Steam libraries and installed games.
import fs from 'node:fs/promises';
import path from 'node:path';
import { getObject, getText, parseVdf } from './vdf.ts';
import type { AppInfoMap } from './appinfo.ts';
import type { Game, ManifestGames } from '../../shared/types.ts';
import { errorCode } from '../../shared/errors.ts';

const NOT_GAMES = new Set(['tool', 'config', 'dlc', 'music', 'video', 'series', 'hardware', 'driver']);
const isDir = async (p: string) => { try { return (await fs.stat(p)).isDirectory(); } catch { return false; } };

export const cleanName = (name: string) => name.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();

export async function readLibraries(steamPath: string): Promise<string[]> {
  const found = new Map([[steamPath.toLowerCase(), steamPath]]);
  try {
    const root = getObject(parseVdf(await fs.readFile(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8')), 'libraryfolders');
    for (const entry of Object.values(root)) {
      const raw = typeof entry === 'string' ? entry : getText(entry, 'path');
      if (!raw || !path.win32.isAbsolute(raw)) continue;
      const p = path.win32.normalize(raw);
      if (!found.has(p.toLowerCase())) found.set(p.toLowerCase(), p);
    }
  } catch (e) { if (errorCode(e) !== 'ENOENT') throw e; }
  return [...found.values()];
}

export async function readInstalledGames(steamPath: string, appinfo: AppInfoMap): Promise<(Game & { installPath: string })[]> {
  const games = new Map<number, Game & { installPath: string }>();
  for (const library of await readLibraries(steamPath)) {
    let files: string[];
    try { files = await fs.readdir(path.join(library, 'steamapps')); } catch { continue; } // drive unplugged
    for (const file of files) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      let state;
      try { state = getObject(parseVdf(await fs.readFile(path.join(library, 'steamapps', file), 'utf8')), 'AppState'); } catch { continue; }
      const appid = Number(getText(state, 'appid'));
      const dir = getText(state, 'installdir');
      if (!appid || !dir) continue;
      const installPath = path.join(library, 'steamapps', 'common', dir);
      if (!(await isDir(installPath))) continue;
      const info = appinfo.get(appid);
      if (appid === 228980 || NOT_GAMES.has(info?.type ?? '')) continue;
      games.set(appid, { appid, name: cleanName(info?.name || getText(state, 'name') || dir), installPath, library, aliases: [] });
    }
  }
  // e.g. MWR Multiplayer is part of the main MWR install: show one game, watch both. Sharing the install folder
  // matters, because Steam also links separate games this way (MGS V: The Phantom Pain and Ground Zeroes).
  for (const [appid, game] of [...games]) {
    const target = games.get(Number(getText(appinfo.get(appid)?.ufs, 'appidredirect')));
    if (target && target !== game && target.installPath.toLowerCase() === game.installPath.toLowerCase()) { target.aliases.push(appid); games.delete(appid); }
  }
  return [...games.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** When Steam last saw the game close and last changed its files, in milliseconds. 0 when unknown. */
export async function readTimes(game: Game): Promise<{ playedAt: number; updatedAt: number }> {
  const times = { playedAt: 0, updatedAt: 0 };
  for (const id of game.library ? [game.appid, ...game.aliases] : []) {
    try {
      const state = getObject(parseVdf(await fs.readFile(path.join(game.library!, 'steamapps', `appmanifest_${id}.acf`), 'utf8')), 'AppState');
      times.playedAt = Math.max(times.playedAt, (Number(getText(state, 'LastPlayed')) || 0) * 1000);
      times.updatedAt = Math.max(times.updatedAt, (Number(getText(state, 'LastUpdated')) || 0) * 1000);
    } catch { /* not installed any more */ }
  }
  return times;
}

const STEAM_BEGAN = Date.UTC(2003, 8, 12); // Steam also writes small numbers that are not real dates

/** When each game was last played, by any account on this PC. Steam keeps this for uninstalled games too. */
export async function readLastPlayed(steamPath: string): Promise<Map<number, number>> {
  const played = new Map<number, number>();
  for (const account of await fs.readdir(path.join(steamPath, 'userdata')).catch(() => [])) {
    try {
      let at = parseVdf(await fs.readFile(path.join(steamPath, 'userdata', account, 'config', 'localconfig.vdf'), 'utf8'));
      // Steam is not consistent about capitals here.
      for (const key of ['userlocalconfigstore', 'software', 'valve', 'steam', 'apps']) at = getObject(at, Object.keys(at).find((k) => k.toLowerCase() === key) ?? key);
      for (const id of Object.keys(at)) {
        const ms = (Number(getText(getObject(at, id), 'LastPlayed')) || 0) * 1000;
        if (ms > Math.max(STEAM_BEGAN, played.get(Number(id)) ?? 0)) played.set(Number(id), ms);
      }
    } catch { /* an account without its own settings */ }
  }
  return played;
}

/** App IDs found in Steam's own records, installed or not. */
export async function readRememberedIds(steamPath: string): Promise<number[]> {
  const ids = new Set<number>();
  try {
    const root = getObject(parseVdf(await fs.readFile(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8')), 'libraryfolders');
    for (const entry of Object.values(root)) for (const id of Object.keys(getObject(entry, 'apps'))) ids.add(Number(id));
  } catch { /* optional source */ }
  const accounts = await fs.readdir(path.join(steamPath, 'userdata')).catch(() => []);
  for (const account of accounts) {
    if (!/^\d+$/.test(account)) continue;
    for (const id of await fs.readdir(path.join(steamPath, 'userdata', account)).catch(() => [])) if (/^\d+$/.test(id)) ids.add(Number(id));
  }
  return [...ids];
}

/**
 * Games Steam still remembers but that are not installed. Their saves may have been left behind.
 * Only worth showing when saves are actually found.
 */
export function rememberedGames(ids: number[], appinfo: AppInfoMap, manifestGames: ManifestGames, installed: Game[]): Game[] {
  const have = new Set(installed.flatMap((g) => [g.appid, ...g.aliases]));
  const out: Game[] = [];
  for (const appid of ids) {
    if (have.has(appid)) continue;
    const info = appinfo.get(appid);
    const known = manifestGames[appid]?.[0];
    if (NOT_GAMES.has(info?.type ?? '') || (!known && info?.type !== 'game')) continue;
    out.push({ appid, name: cleanName(info?.name || known?.name || `App ${appid}`), installPath: null, library: null, aliases: [] });
  }
  return out;
}
