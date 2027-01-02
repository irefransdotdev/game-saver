// Turns every known rule about a game's saves into the real files on this PC.
import fs from 'node:fs/promises';
import path from 'node:path';
import { getObject, getText, isObject, parseVdf } from '../steam/vdf.ts';
import type { VdfObject } from '../steam/vdf.ts';
import type { Env, Game, LocatedFile, LocatedSaves, ManifestEntry, PortablePath, RegistryAccess, SaveFolder } from '../../shared/types.ts';
import { errorCode } from '../../shared/errors.ts';

/** A game being looked up. Only the app ID is always known. */
export type LocateGame = Pick<Game, 'appid'> & Partial<Game>;
/** Everything known about where a game saves. */
export interface SaveSources { ufs?: VdfObject; manifest?: ManifestEntry[]; custom?: string[]; registry?: RegistryAccess }

/** pattern: an absolute path with marked wildcards. */
interface Rule { source: string; pattern: string; filesOnly?: boolean; /** Files in the folder that are not saves. */ skip?: RegExp; }
type Skipped = { source: string; reason: string };
type Roots = Record<string, string>;
type Add = (file: string) => void;

const win = path.win32;
const lower = (s: string) => s.toLowerCase();
const IGNORED_FILES = new Set(['steam_autocloud.vdf', 'desktop.ini', 'thumbs.db']);

// Private marks for wildcards, so that characters in real folder names are never mistaken for them.
const STAR = '\u0001', DEEP = '\u0002', DIGITS = '\u0003', ONE = '\u0004';
const WILD = /[\u0001-\u0004]/;

/** Named locations. Backups store "root + relative path", so they survive a moved Steam library or Documents folder. */
const rootPaths = (env: Env, game?: LocateGame | null): Record<string, string | null | undefined> => ({
  gameInstall: game?.installPath,
  steamUserdata: env.steamPath && win.join(env.steamPath, 'userdata'),
  ubisoft: env.ubisoftPath,
  winDocuments: env.documents,
  savedGames: env.savedGames,
  localLow: env.localLow,
  localAppData: env.localAppData,
  roaming: env.roaming,
  programData: env.programData,
  public: env.publicDir,
  home: env.home,
  cpySaves: env.cpySaves ?? (game?.installPath && win.join(win.parse(game.installPath).root, 'CPY_SAVES')),
});

/** Every location name a backup can use. Shared files naming anything else are refused. */
export const ROOTS = Object.keys(rootPaths({} as Env));

/** The locations that exist for this PC and game. */
export function rootsFor(env: Env, game?: LocateGame | null): Roots {
  return Object.fromEntries(Object.entries(rootPaths(env, game)).flatMap(([k, v]) => (v ? [[k, win.normalize(v)]] : [])));
}

export const isInside = (child: string, parent: string) => {
  const rel = win.relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('..\\') && !win.isAbsolute(rel);
};

/** Chooses the most specific root. */
export function toPortable(abs: string, roots: Roots): PortablePath {
  let best: string | null = null;
  for (const [root, base] of Object.entries(roots)) {
    if (isInside(abs, base) && (!best || base.length > roots[best].length)) best = root;
  }
  if (best) return { root: best, rel: win.relative(roots[best], abs).replaceAll('\\', '/') };
  const drive = /^([a-z]):\\/i.exec(abs);
  if (!drive) throw new Error(`Unsupported location: ${abs}`);
  return { root: `drive_${drive[1].toUpperCase()}`, rel: abs.slice(3).replaceAll('\\', '/') };
}

export function fromPortable({ root, rel }: PortablePath, roots: Roots): string | null {
  const parts = String(rel).split('/');
  if (!rel || parts.some((p) => p === '' || p === '.' || p === '..' || /[\\:*?"<>|\u0000-\u001f]/.test(p))) throw new Error(`Unsafe path in backup: ${rel}`);
  const drive = /^drive_([A-Z])$/.exec(root);
  const base = drive ? `${drive[1]}:\\` : Object.hasOwn(roots, root) ? roots[root] : null;
  if (!base) return null; // e.g. the game is not installed right now
  const abs = win.join(base, ...parts);
  if (!isInside(abs, base)) throw new Error(`Unsafe path in backup: ${rel}`);
  return abs;
}

// Folders that must never be backed up whole, nor any parent of them.
function protectedDirs(env: Env, game?: LocateGame | null): string[] {
  return [
    ...Object.values(rootsFor(env, game)),
    env.documents && win.join(env.documents, 'My Games'),
    env.home && win.join(env.home, 'AppData'),
    env.home && win.join(env.home, 'Desktop'),
    env.home && win.join(env.home, 'Downloads'),
    env.winDir, env.steamPath,
    game?.library && win.join(game.library, 'steamapps', 'common'),
    'C:\\Program Files', 'C:\\Program Files (x86)',
  ].filter((p) => typeof p === 'string' && p !== '').map((p) => win.normalize(p as string));
}

export function isTooBroad(folder: string, env: Env, game?: LocateGame | null): boolean {
  const p = lower(win.normalize(folder).replace(/(?<!:)\\+$/, ''));
  if (win.parse(p).root === p) return true;
  return protectedDirs(env, game).some((d) => lower(d) === p || isInside(lower(d), p));
}

/** Checks a marked pattern: its fixed part must be specific, or its wildcard must name something. */
function rejectReason(pattern: string, env: Env, game: LocateGame): string | null {
  const parts = pattern.split('\\');
  const firstWild = parts.findIndex((p) => WILD.test(p));
  if (firstWild === -1) return isTooBroad(pattern, env, game) ? 'covers a whole system or game folder' : null;
  const base = parts.slice(0, firstWild).join('\\');
  if (!isTooBroad(/^[a-z]:$/i.test(base) ? `${base}\\` : base, env, game)) return null;
  const inGame = game.installPath && lower(base) === lower(win.normalize(game.installPath));
  const rest = parts.slice(firstWild);
  const named = (s: string) => /[a-z0-9]/i.test(s.replace(/[\u0001-\u0004]/g, ''));
  // userdata\<account>\<appid>\...: the app ID after the account makes it specific.
  if (env.steamPath && lower(base) === lower(win.join(env.steamPath, 'userdata'))) {
    return rest[0] !== DEEP && rest[1] === String(game.appid) || (game.aliases ?? []).some((a) => rest[1] === String(a)) ? null : 'matches other games';
  }
  if (inGame ? rest.some(named) : named(rest[0])) return null;
  return 'matches everything in a shared folder';
}

const segmentRegex = (seg: string) => new RegExp('^' + [...seg].map((c) => (
  c === STAR || c === DEEP ? '.*' : c === DIGITS ? '\\d+' : c === ONE ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
)).join('') + '$', 'i');

const list = async (dir: string) => { try { return await fs.readdir(dir, { withFileTypes: true }); } catch { return []; } };

async function walk(dir: string, add: Add): Promise<void> {
  for (const e of await list(dir)) {
    if (e.isSymbolicLink()) continue;
    const p = win.join(dir, e.name);
    if (e.isDirectory()) await walk(p, add);
    else if (e.isFile()) add(p);
  }
}

/** Expands a marked pattern. Matching a folder includes everything in it unless filesOnly is set. */
async function expand(pattern: string, filesOnly: boolean, add: Add): Promise<void> {
  const parts = pattern.split('\\');
  async function step(dir: string, i: number): Promise<void> {
    if (i === parts.length) {
      if (!filesOnly) await walk(dir, add);
      return;
    }
    const last = i === parts.length - 1;
    const seg = parts[i];
    if (!WILD.test(seg)) {
      const p = win.join(dir, seg);
      let st; try { st = await fs.stat(p); } catch { return; }
      if (st.isDirectory()) await step(p, i + 1);
      else if (last) add(p);
      return;
    }
    if (seg === DEEP) {
      await step(dir, i + 1);
      for (const e of await list(dir)) if (e.isDirectory()) await step(win.join(dir, e.name), i);
      return;
    }
    const re = segmentRegex(seg);
    for (const e of await list(dir)) {
      if (!re.test(e.name)) continue;
      if (e.isDirectory()) await step(win.join(dir, e.name), i + 1);
      else if (e.isFile() && last) add(win.join(dir, e.name));
    }
  }
  await step(`${parts[0]}\\`, 1);
}

const markGlob = (s: string) => s.split(/[\\/]+/).map((p) => (p === '**' ? DEEP : p.replace(/\*+/g, STAR).replace(/\?/g, ONE))).join('\\');

// --- sources ---

function manifestRules(entries: ManifestEntry[], env: Env, game: LocateGame): { rules: Rule[]; registry: string[] } {
  const rules: Rule[] = [], registry = new Set<string>();
  // Exact app ID matches win; "extra" IDs (DLC, editions) are only a fallback.
  const exact = entries.filter((e) => e.primary);
  for (const entry of exact.length ? exact : entries) {
    for (const raw of entry.files) {
      const storeRoots = raw.startsWith('<root>') ? [env.steamPath, game.library, env.ubisoftPath] : [null];
      for (const storeRoot of new Set(storeRoots)) {
        const map: Record<string, string | null | undefined> = {
          root: storeRoot, base: game.installPath, game: game.installPath && win.basename(game.installPath),
          home: env.home, storeGameId: String(game.appid), storeUserId: STAR, osUserName: env.userName,
          winAppData: env.roaming, winLocalAppData: env.localAppData, winLocalAppDataLow: env.localLow,
          winDocuments: env.documents, winPublic: env.publicDir, winProgramData: env.programData, winDir: env.winDir,
        };
        let known = true;
        const pattern = markGlob(raw).replace(/<(\w+)>/g, (_, k: string) => { if (!map[k]) known = false; return map[k] ?? ''; });
        if (known) rules.push({ source: 'Save database', pattern });
      }
    }
    for (const key of entry.registry) registry.add(key.replaceAll('/', '\\'));
  }
  return { rules, registry: [...registry] };
}

function autoCloudRules(ufs: VdfObject | undefined, env: Env, game: LocateGame): Rule[] {
  const dirs: Record<string, string | null | undefined> = {
    gameinstall: game.installPath, winmydocuments: env.documents, winappdatalocal: env.localAppData,
    winappdatalocallow: env.localLow, winappdataroaming: env.roaming, winsavedgames: env.savedGames,
    winprogramdata: env.programData, windowshome: env.home,
  };
  const overrides = Object.values(getObject(ufs, 'rootoverrides')).filter(isObject).filter((o) => /^windows$/i.test(getText(o, 'os')));
  const rules: Rule[] = [];
  for (const file of Object.values(getObject(ufs, 'savefiles')).filter(isObject)) {
    const platforms = Object.values(getObject(file, 'platforms')).map((p) => lower(String(p)));
    if (platforms.length && !platforms.some((p) => p === 'all' || p === 'windows')) continue;
    const variants = [{ root: getText(file, 'root'), sub: getText(file, 'path') }];
    for (const o of overrides) {
      if (lower(getText(o, 'root')) !== lower(getText(file, 'root'))) continue;
      let sub = getText(file, 'path');
      for (const t of Object.values(getObject(o, 'pathtransforms'))) {
        const find = getText(t, 'find');
        if (find) sub = sub.replace(find, () => getText(t, 'replace'));
      }
      variants.push({ root: getText(o, 'useinstead'), sub: `${getText(o, 'addpath')}/${sub}` });
    }
    for (const { root, sub } of variants) {
      const dir = dirs[lower(root)];
      if (!dir) continue;
      const mask = (getText(file, 'pattern') || '*').replace(/^\*\.\*$/, '*'); // Windows treats *.* as "every file"
      const folder = markGlob(sub).replace(/\{(64BitSteamID|Steam3AccountID)\}/gi, DIGITS);
      const pattern = [dir, ...folder.split('\\').filter((s) => s && s !== '.'), ...(Number(getText(file, 'recursive')) ? [DEEP] : []), markGlob(mask)].join('\\');
      rules.push({ source: 'Steam Auto-Cloud', pattern, filesOnly: true });
    }
  }
  return rules;
}

async function userdataRules(env: Env, game: LocateGame): Promise<Rule[]> {
  const rules: Rule[] = [];
  if (!env.steamPath) return rules;
  const byId: Record<string, string | null | undefined> = { 1: game.installPath, 2: env.documents, 3: env.localAppData, 4: env.roaming, 9: env.savedGames, 10: env.programData, 12: env.localLow, 18: env.home };
  for (const appid of [game.appid, ...(game.aliases ?? [])]) {
    rules.push({ source: 'Steam Cloud folder', pattern: win.join(env.steamPath, 'userdata', DIGITS, String(appid), 'remote') });
    for (const account of await list(win.join(env.steamPath, 'userdata'))) {
      if (!account.isDirectory() || !/^\d+$/.test(account.name)) continue;
      let cache;
      try { cache = parseVdf(await fs.readFile(win.join(env.steamPath, 'userdata', account.name, String(appid), 'remotecache.vdf'), 'utf8')); } catch { continue; }
      for (const [name, info] of Object.entries(getObject(cache, String(appid)))) {
        const dir = byId[getText(info, 'root')];
        if (dir && !/[%*?:]/.test(name)) rules.push({ source: 'Steam Cloud record', pattern: win.join(dir, name), filesOnly: true });
      }
    }
  }
  return rules;
}

/**
 * A replaced Ubisoft loader next to the game's program saves to Public Documents\uPlay\CODEX\Saves\<name>.
 * The name is in its CODEX.ini. Without one it is always UnnamedGame, so the loader itself has to say so.
 */
async function codexName(dir: string): Promise<string | null> {
  const loader = (await list(dir)).find((e) => e.isFile() && /^(uplay|upc)_r\d_loader(64)?\.dll$/i.test(e.name));
  if (!loader) return null;
  const file = win.join(dir, loader.name);
  try {
    if ((await fs.stat(file)).size > 16 * 1024 * 1024) return null;
    const code = await fs.readFile(file);
    if (!['\\uPlay\\', 'CODEX\\', 'UnnamedGame'].every((s) => code.includes(s, 0, 'utf16le'))) return null;
  } catch { return null; }
  const ini = await fs.readFile(win.join(dir, 'CODEX.ini'), 'utf8').catch(() => '');
  const name = /^\s*GameName\s*=\s*"?([^"\r\n]*)/mi.exec(ini)?.[1].trim() || 'UnnamedGame';
  return /[\\/:*?<>|]/.test(name) || !/[a-z0-9]/i.test(name) ? null : name;
}

// What emulators keep next to the saves: achievements, statistics and their own settings.
const NOT_A_SAVE = /(^|\\)((stats|userstats|achievements?|achievement_images|leaderboards?|images|controller|settings|steam_settings)\\.*|(achievements?|achiev|stats|user_stats|leaderboards?)\.(ini|json|bin|txt)|(playtime|steam_appid)\.txt|filemappings\.ini|achievement)$/i;

/** Folders called steam_settings in the game. They can be deep, next to the Steam file of the game's engine. */
async function steamSettings(dir: string, depth = 7): Promise<string[]> {
  const found: string[] = [];
  await Promise.all((await list(dir)).filter((e) => e.isDirectory()).map(async (e) => {
    const sub = win.join(dir, e.name);
    if (/^steam_settings$/i.test(e.name)) found.push(sub);
    else if (depth > 1) found.push(...await steamSettings(sub, depth - 1));
  }));
  return found;
}

/** Folders a game's own emulator settings move its saves to. They hold a folder named by app ID. */
async function movedSaves(installPath: string, env: Env): Promise<string[]> {
  const dirs: string[] = [];
  const read = (file: string) => fs.readFile(file, 'utf8').catch(() => '');
  for (const settings of await steamSettings(installPath)) {
    const beside = win.dirname(settings);
    const section = /^\s*\[user::saves\]([^]*?)(?=^\s*\[|$(?![^]))/mi.exec(await read(win.join(settings, 'configs.user.ini')))?.[1] ?? '';
    const value = (key: string) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*"?([^"\\r\\n]*)`, 'mi').exec(section)?.[1].trim();
    const txt = async (dir: string) => (await read(win.join(dir, 'local_save.txt'))).trim();
    const local = [value('local_save_path'), await txt(settings), await txt(beside)];
    for (const dir of local) if (dir && !/[*?"<>|\r\n\u0000-\u001f]/.test(dir)) dirs.push(win.resolve(beside, dir));
    const name = value('saves_folder_name');
    if (env.roaming && name && !/[\\/:*?"<>|]|^\.+$/.test(name)) dirs.push(win.join(env.roaming, name));
  }
  return dirs;
}

// What Unity itself writes next to a game's saves.
const UNITY_FILE = /(^|\\)((unity|crashes|logs|cache|com\.unity\.addressables)\\.*|[^\\]*\.(log|dmp)|output_log\.txt)$/i;

/** Unity games name their company and title in <game>_Data\app.info. Unity then saves in these two places. */
export async function unityPlaces({ installPath }: LocateGame, env: Env): Promise<{ folder: string | null; key: string } | null> {
  if (!installPath) return null;
  const data = (await list(installPath)).find((e) => e.isDirectory() && /_data$/i.test(e.name));
  const info = data ? await fs.readFile(win.join(installPath, data.name, 'app.info'), 'utf8').catch(() => '') : '';
  const names = info.split(/\r?\n/).slice(0, 2).map((n) => n.trim());
  if (names.length < 2 || names.some((n) => !/[\p{L}\p{N}]/u.test(n))) return null;
  const [company, title] = names.map((n) => n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, ''));
  return { folder: env.localLow && win.join(env.localLow, company, title), key: `HKEY_CURRENT_USER\\Software\\${names.map((n) => n.replaceAll('\\', '_')).join('\\')}` };
}

/**
 * Some copies of a game keep saves outside the official folder, which the save database does not list.
 * Only places that name this game, by app ID or title, or that its own install folder points to are used.
 */
async function otherCopyRules(game: LocateGame, env: Env): Promise<Rule[]> {
  const rule = (...parts: string[]): Rule => ({ source: 'Found on this PC', pattern: win.join(...parts) });
  const rules: Rule[] = [];
  const moved = game.installPath ? await movedSaves(game.installPath, env) : [];
  for (const id of [game.appid, ...(game.aliases ?? [])].map(String)) {
    for (const dir of moved) rules.push(rule(dir, id, 'remote'));
    const mixed = (base: string | null, ...parts: string[]) => { if (base) rules.push({ ...rule(base, ...parts, id), skip: NOT_A_SAVE }); };
    mixed(env.roaming, 'SmartSteamEmu'); mixed(env.roaming, 'EMPRESS'); mixed(env.roaming, 'EMPRESS', 'remote'); mixed(env.publicDir, 'Documents', 'EMPRESS');
    mixed(env.documents, 'SKIDROW'); mixed(env.localAppData, 'SKIDROW'); mixed(env.documents, 'Steam', 'TENOKE'); mixed(env.programData, 'Steam', 'RLD!');
    mixed(env.publicDir, 'Documents', 'CPY_SAVES');
    if (env.roaming) {
      for (const dir of ['Goldberg SteamEmu Saves', 'GSE Saves']) rules.push(rule(env.roaming, dir, id, 'remote'));
      rules.push(rule(env.roaming, 'Steam', 'CODEX', id, 'remote'));
    }
    if (env.publicDir) {
      rules.push(rule(env.publicDir, 'Documents', 'OnlineFix', id, 'Saves'));
      for (const dir of ['CODEX', 'RUNE']) rules.push(rule(env.publicDir, 'Documents', 'Steam', dir, id, 'remote'));
    }
  }
  const names = [game.name, game.installPath && win.basename(game.installPath)].filter((n) => typeof n === 'string').map((n) => n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim());
  if (env.roaming) for (const name of new Set(names)) if (/[a-z0-9]/i.test(name)) rules.push(rule(env.roaming, '.1911', name, 'profile'));
  // A CPY.ini next to the game's program means it saves to <drive of the game>\CPY_SAVES.
  const { installPath } = game;
  if (installPath) {
    const dirs = [installPath, ...(await list(installPath)).filter((e) => e.isDirectory()).map((e) => win.join(installPath, e.name))];
    for (const dir of dirs) {
      const ini = await fs.readFile(win.join(dir, 'CPY.ini'), 'utf8').catch(() => '');
      if (/^SavePath\s*=\s*%DEFAULT_CPY_DIR%/mi.test(ini) && /^UplayID\s*=/mi.test(ini)) {
        rules.push(rule(rootsFor(env, game).cpySaves, 'UPLAY'));
        if (env.publicDir) rules.push(rule(env.publicDir, 'Documents', 'CPY_SAVES', 'UPLAY'));
      }
      const name = env.publicDir && await codexName(dir);
      if (name) rules.push(rule(env.publicDir!, 'Documents', 'uPlay', 'CODEX', 'Saves', name));
    }
  }
  return rules;
}

export function isSafeRegistryKey(key: string): boolean {
  const m = /^(?:HKEY_CURRENT_USER|HKCU)\\Software\\(.+)$/i.exec(key);
  if (!m || /[<>*?"]/.test(key) || key.includes('..')) return false;
  const rest = m[1].split('\\').filter(Boolean);
  const shared = /^(microsoft|valve|classes|wow6432node|policies|unity technologies|epic games|ubisoft|electronic arts|google)$/i;
  return rest.length > 0 && !(rest.length === 1 && shared.test(rest[0])) && !/^(microsoft|classes|policies)$/i.test(rest[0]);
}

const commonDir = (files: string[]) => {
  let parts = win.dirname(files[0]).split('\\');
  for (const f of files) {
    const other = win.dirname(f).split('\\');
    let n = 0;
    while (n < parts.length && lower(parts[n]) === lower(other[n] ?? '')) n++;
    parts = parts.slice(0, n);
  }
  return parts.length === 1 ? `${parts[0]}\\` : parts.join('\\');
};

function displayDir(pattern: string, hits: string[], env: Env, game: LocateGame): string {
  const parts = pattern.split('\\');
  const wild = parts.findIndex((p) => WILD.test(p));
  const fixed = wild === -1 ? pattern : parts.slice(0, wild).join('\\');
  const isFile = hits.length === 1 && lower(hits[0]) === lower(fixed);
  return isFile || isTooBroad(fixed, env, game) ? commonDir(hits) : fixed;
}

/** Where Windows puts the files of an old game that may not write to a system folder such as Program Files. */
function virtualStore(pattern: string, env: Env): string | null {
  const rest = pattern.slice(3);
  if (!env.localAppData || !env.winDir || lower(pattern.slice(0, 3)) !== lower(win.parse(env.winDir).root)) return null;
  return /^(program files( \(x86\))?|programdata|windows)\\/i.test(rest) ? win.join(env.localAppData, 'VirtualStore', rest) : null;
}

/** All usable rules for a game, with over-broad ones removed. */
async function collectRules(game: LocateGame, env: Env, { ufs, manifest = [], custom = [] }: SaveSources = {}) {
  const fromManifest = manifestRules(manifest, env, game);
  const fromSteam = autoCloudRules(ufs, env, game);
  // Where the saves are listed, that is more exact than everything Unity keeps.
  const unity = fromManifest.rules.length || fromSteam.length ? null : await unityPlaces(game, env);
  const all: Rule[] = [
    ...(await userdataRules(env, game)),
    ...fromSteam,
    ...(unity?.folder ? [{ source: 'Game files', pattern: unity.folder, skip: UNITY_FILE }] : []),
    ...fromManifest.rules,
    ...(await otherCopyRules(game, env)),
    ...custom.map((c) => ({ source: 'Added by you', pattern: win.normalize(c) })),
  ];
  const rules: Rule[] = [], skipped: Skipped[] = [];
  for (const rule of all) {
    const pattern = win.normalize(rule.pattern).replace(/(?<!:)\\+$/, '');
    if (!/^[a-z]:\\/i.test(pattern)) continue;
    const reason = rejectReason(pattern, env, game);
    if (reason) skipped.push({ source: rule.source, reason });
    else {
      rules.push({ ...rule, pattern });
      const moved = rule.source === 'Added by you' ? null : virtualStore(pattern, env);
      if (moved) rules.push({ ...rule, pattern: moved });
    }
  }
  const chosen = custom.filter((c) => /^HKEY_/i.test(c));
  return {
    rules, skipped, registryKeys: [...new Set([...fromManifest.registry, ...chosen])].filter(isSafeRegistryKey),
    // Often only settings such as the volume, so on its own it is not a save.
    extraKey: unity && !fromManifest.registry.length && isSafeRegistryKey(unity.key) && !chosen.includes(unity.key) ? unity.key : null,
  };
}

export interface LocationChecker { file(abs: string): boolean; registryKey(key: string): boolean }

/**
 * Answers "is this a place where the game is known to keep saves?" without needing the file to exist.
 * Backups from other people may only write to such places.
 */
export async function saveLocationChecker(game: LocateGame, env: Env, sources: SaveSources): Promise<LocationChecker> {
  const { rules, registryKeys, extraKey } = await collectRules(game, env, sources);
  const compiled = rules.map((r) => ({ filesOnly: r.filesOnly, parts: r.pattern.split('\\').map((p) => (p === DEEP ? DEEP : segmentRegex(p))) }));
  const match = (parts: (string | RegExp)[], i: number, segs: string[], j: number, filesOnly?: boolean): boolean => {
    if (i === parts.length) return j === segs.length || !filesOnly;
    const part = parts[i];
    if (typeof part === 'string') { // any number of folders
      for (let k = j; k <= segs.length; k++) if (match(parts, i + 1, segs, k, filesOnly)) return true;
      return false;
    }
    return j < segs.length && part.test(segs[j]) && match(parts, i + 1, segs, j + 1, filesOnly);
  };
  return {
    file: (abs) => compiled.some((c) => match(c.parts, 0, win.normalize(abs).split('\\'), 0, c.filesOnly)),
    registryKey: (key) => [...registryKeys, extraKey ?? ''].some((k) => lower(k) === lower(key)),
  };
}

export interface LocateResult extends LocatedSaves { folders: SaveFolder[]; skipped: Skipped[] }

export async function locateSaves(game: LocateGame, env: Env, sources: SaveSources = {}): Promise<LocateResult> {
  const { registry } = sources;
  const { rules, skipped, registryKeys, extraKey } = await collectRules(game, env, sources);
  const roots = rootsFor(env, game);
  const files = new Map<string, string>(), folders = new Map<string, { path: string; sources: Set<string> }>();

  for (const { source, pattern, filesOnly, skip } of rules) {
    const hits = new Set<string>();
    await expand(pattern, filesOnly ?? false, (p) => { if (!IGNORED_FILES.has(lower(win.basename(p))) && !skip?.test(win.relative(pattern, p))) hits.add(p); });
    if (!hits.size) continue;
    const dir = displayDir(pattern, [...hits], env, game);
    const known = folders.get(lower(dir));
    if (known) known.sources.add(source);
    else folders.set(lower(dir), { path: dir, sources: new Set([source]) });
    for (const abs of hits) if (!files.has(lower(abs))) files.set(lower(abs), abs);
  }

  const out: LocatedFile[] = [];
  for (const abs of files.values()) {
    try {
      const st = await fs.stat(abs);
      out.push({ ...toPortable(abs, roots), abs, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) });
    } catch (e) { if (errorCode(e) !== 'ENOENT') throw e; } // deleted while scanning
  }
  out.sort((a, b) => (a.root + a.rel < b.root + b.rel ? -1 : 1));

  const keys: string[] = [];
  if (registry) for (const key of [...registryKeys, ...(extraKey && out.length ? [extraKey] : [])]) if (await registry.exists(key)) keys.push(key);

  // Show only the outermost folders.
  const all = [...folders.values()];
  const shown = all.filter((f) => !all.some((o) => o !== f && isInside(lower(f.path), lower(o.path))));
  return { files: out, registry: keys, folders: shown.map((f) => ({ path: f.path, sources: [...f.sources] })), skipped };
}
