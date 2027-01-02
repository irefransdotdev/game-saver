// Finds where a game saves by what changed while it was running. Works for any copy of a game, but other programs write files too,
// so the results are ranked and only suggested.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Env, SearchedFolders, SuggestedSave } from '../../shared/types.ts';
import { isInside, isTooBroad } from './locate.ts';
import type { LocateGame } from './locate.ts';
import { folders, measure, MOST, namesOf, same, without } from './suggest.ts';

const win = path.win32;
const lower = (s: string) => s.toLowerCase();
const DEPTH = 9;
const LONGEST = 30_000; // milliseconds. A slow disk then gives what was found so far

// Folders that other programs keep busy, or that never hold saves.
const SKIP = /^(\.(git|svn|vscode|idea|cache|npm|nuget|gradle|m2|android|docker|claude|cargo|config|ssh|venv).*|game.?saver|microsoft.*|packages|package cache|temp|tmp|programs|windows.*|google|bravesoftware|mozilla|opera software|vivaldi|nvidia.*|amd|intel|d3dscache|.*cache|cache.*|.*cache2|crash.*|logs?|indexeddb|service worker|local storage|session storage|blob_storage|network|electron|discord|slack|spotify|adobe|docker|git|code|cursor|claude.*|npm.*|node.*|yarn|pnpm.*|pip|uv|python.*|rustup|go-build|nuget|jetbrains|epicgameslauncher|battle\.net|onedrive|dropbox|unity|steam_settings|stats|achievements?)$/i;
const HOME_SKIP = /^(\..*|appdata|documents|saved games|desktop|downloads|pictures|videos|music|contacts|favorites|links|searches|onedrive.*|3d objects|application data|my documents|local settings|ntuser.*)$/i;
const NEVER = /\.(log|tmp|temp|lock|etl|dmp|mdmp|ldb|pb|vdf|acf|url|lnk|jpe?g|ico|dds|dll|exe|sys|msi|js|css|html?|ts|map|ttf|md|py|(db|sqlite)-(wal|shm|journal)|upipelinecache|ushaderprecache)$/i;
const SAVE_TYPE = /\.(sav\w*|save\w*|\w*save|dat|bin|es3|rvdata2?|rxdata|sl2|slot|gam|game|profile|prf|sol|lsd|ess|fos|sv|plr|wld|usr|state|bytes)$/i;
const PLAIN_TYPE = /\.(ini|cfg|config|conf|json|xml|txt|ya?ml)$/i;
const SAVE_NAME = /save|slot\W?\d|profile|checkpoint|progress|campaign/i, SETTINGS_NAME = /setting|config|option|graphic|input|keybind|window|video|audio|launcher/i;
const SAVE_FOLDER = /^(.*save.*|profiles?|slots?|players?\d?)$/i;
/** One slot, user or profile among several, so its parent is the save folder. */
const ONE_OF_MANY = /^(\d+|[0-9a-f-]{12,}|(user|slot|profile|save|savegame|game|player|steam)[ _-]?[0-9a-f]{1,20})$/i;

/** Everywhere a game can save, whichever game it is. drives: those with the games on them. skip: folders to leave alone, such as the backups. */
async function commonPlaces(env: Env, drives: string[], skip: string[]): Promise<string[]> {
  const places = [env.documents, env.savedGames, env.roaming, env.localAppData, env.localLow, env.programData, env.publicDir].filter((p) => typeof p === 'string' && p !== '').map((p) => win.normalize(p as string));
  for (const d of await folders(env.home)) if (!HOME_SKIP.test(d) && !SKIP.test(d)) places.push(win.join(env.home, d));
  for (const drive of drives) for (const d of await folders(drive)) if (/saves?$/i.test(d)) places.push(win.join(drive, d));
  const not = skip.map((s) => lower(win.normalize(s)));
  return [...new Set(places)].filter((p) => !not.some((s) => s === lower(p) || isInside(lower(p), s)));
}
const steamPlaces = (env: Env) => env.steamPath && win.join(env.steamPath, 'userdata');

/** The list the user sees in Settings, made from the same places the search uses. */
export async function searchedFolders(env: Env, installPaths: string[], backupDir: string): Promise<SearchedFolders> {
  const unique = (list: string[]) => [...new Map(list.map((p) => [lower(p), p])).values()].sort((a, b) => a.localeCompare(b));
  // Steam notes its own folder in small letters. Windows knows how it is written.
  const written = async (p: string) => { const real = await fs.realpath(p).catch(() => p); return lower(real) === lower(p) ? real : p; };
  const steam = steamPlaces(env);
  return {
    folders: await commonPlaces(env, unique(installPaths.map((p) => win.parse(win.normalize(p)).root)), [backupDir]),
    games: unique(await Promise.all(unique(installPaths.map((p) => win.dirname(win.normalize(p)))).map(written))),
    steam: steam && await written(steam), home: win.normalize(env.home),
  };
}

interface Changed { file: string; base: string; at: number }

async function changedIn(base: string, from: number, to: number, until: number, out: Changed[], depth = DEPTH, dir = base): Promise<void> {
  if (Date.now() > until) return;
  await Promise.all((await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).map(async (e) => {
    const file = win.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 1 && !SKIP.test(e.name)) await changedIn(base, from, to, until, out, depth - 1, file); }
    else if (e.isFile() && !NEVER.test(e.name)) {
      const st = await fs.stat(file).catch(() => null);
      if (st?.size && st.mtimeMs >= from && st.mtimeMs <= to) out.push({ file, base, at: st.mtimeMs });
    }
  }));
}

/** How much a file looks like a save, without opening it. Its type alone proves little: .dat and .json are used by everything. */
function rateName({ file, base }: Changed): number {
  const name = win.basename(file);
  let points = SAVE_TYPE.test(name) ? 3 : PLAIN_TYPE.test(name) ? 0 : win.extname(name) ? -1 : 1;
  if (SAVE_NAME.test(name)) points += 2;
  if (SETTINGS_NAME.test(name)) points -= 3;
  if ([win.basename(base).replace(/^saved games$/i, ''), ...win.relative(base, win.dirname(file)).split('\\')].some((p) => SAVE_FOLDER.test(p))) points += 2;
  return points;
}

/** What the start of the file adds to that. */
async function rateContents(file: string, title: string): Promise<number> {
  let points = 0;
  const head = Buffer.alloc(1024);
  try { const f = await fs.open(file); try { await f.read(head, 0, head.length, 0); } finally { await f.close(); } } catch { return points; } // in use
  if (head.toString('latin1', 0, 4) === 'GVAS') points += 4; // Unreal
  if (!PLAIN_TYPE.test(file) && title.length > 4 && [head.toString('latin1'), head.toString('utf16le')].some((s) => same(s).includes(title))) points += 3;
  return points;
}

const shared = (dirs: string[]) => dirs.reduce((a, b) => { while (a !== b && !isInside(b, a)) a = win.dirname(a); return a; });

/** from and to: when the game ran. updatedAt: when Steam last wrote the game's own files. skip: folders that are not this game's saves. Best first. */
export async function savesFromPlaying(game: LocateGame, env: Env, { from, to, skip, updatedAt = 0 }: { from: number; to: number; skip: string[]; updatedAt?: number }): Promise<SuggestedSave[]> {
  const { installPath } = game, until = Date.now() + LONGEST, changed: Changed[] = [];
  const names = await namesOf(game, installPath), title = same(game.name ?? '');
  const places = await commonPlaces(env, installPath ? [win.parse(installPath).root] : [], skip), steam = steamPlaces(env);
  if (installPath) places.push(win.normalize(installPath));
  const whole = new Set(places.filter((p) => lower(win.dirname(p)) === lower(win.normalize(env.home)) && !/\\(documents|saved games)$/i.test(p))); // one program each
  const inGame = installPath && win.normalize(installPath);
  const ofSteam = new Set<string>(); // Steam keeps these per game
  if (steam) for (const a of await folders(steam)) for (const id of [game.appid, ...(game.aliases ?? [])]) ofSteam.add(win.join(steam, a, String(id)));
  places.push(...ofSteam);
  // An update writes thousands of files at once, and none of them is a save.
  for (const base of new Set(places)) await changedIn(base, base === inGame && updatedAt < to ? Math.max(from, updatedAt + 1000) : from, to, until - LONGEST / 3, changed);

  // Everything in a folder named like the game belongs together. Elsewhere each folder stands alone.
  const groups = new Map<string, { dirs: { dir: string; points: number }[]; points: number; at: number; top: string }>();
  const rated = changed.map((c) => ({ c, points: rateName(c) })).sort((a, b) => b.points - a.points); // the likely ones first, in case time runs out
  for (const { c, points: named } of rated) {
    const dir = win.dirname(c.file), parts = win.relative(c.base, dir).split('\\').filter(Boolean);
    const at = parts.findIndex((p) => names.has(same(p))), own = at >= 0 || names.has(same(win.basename(c.base))) && c.base !== installPath;
    const points = named + (own ? 3 : 0) + (Date.now() < until - LONGEST / 6 ? await rateContents(c.file, title) : 0);
    // One sign is not enough where other programs write too: .dat and .bin files change all the time.
    if (points < (c.base === inGame ? 3 : own || ofSteam.has(c.base) ? 4 : 5)) continue;
    const top = own || whole.has(c.base) ? win.join(c.base, ...parts.slice(0, at + 1)) : dir, group = groups.get(top.toLowerCase()) ?? { dirs: [], points: 0, at: 0, top };
    group.dirs.push({ dir, points }); group.at = Math.max(group.at, c.at);
    group.points = Math.max(group.points, points + (own ? 3 : 0)); // its name says more than another game's save file
    groups.set(top.toLowerCase(), group);
  }
  const found: { path: string; points: number; at: number }[] = [];
  for (const { dirs, points, at, top } of groups.values()) {
    const best = Math.max(...dirs.map((d) => d.points));
    let dir = shared(dirs.filter((d) => d.points >= best - 2).map((d) => d.dir)); // not everything else the game writes
    const inner = win.relative(top, dir).split('\\').filter(Boolean), save = inner.findIndex((p) => SAVE_FOLDER.test(p) && !ONE_OF_MANY.test(p));
    if (save >= 0) dir = win.join(top, ...inner.slice(0, save + 1));
    while (ONE_OF_MANY.test(win.basename(dir)) && !isTooBroad(win.dirname(dir), env, game)) dir = win.dirname(dir);
    if (!isTooBroad(dir, env, game)) found.push({ path: dir, points, at });
  }
  const results: SuggestedSave[] = [];
  for (const { path: p } of found.sort((a, b) => b.points - a.points || b.at - a.at)) {
    if (!without([{ path: p, files: 1, bytes: 0, changedAt: 0 }], [...skip, ...results.map((r) => r.path)]).length) continue;
    const m = await measure(p, until);
    if (m) results.push({ ...m, played: true });
    if (results.length === MOST) break;
  }
  return results;
}
