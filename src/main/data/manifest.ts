// Public save-location database (Ludusavi manifest, compiled from PCGamingWiki).
// Heavy, so the app calls it through worker.js. The 30+ MB YAML is reduced once to a small JSON index keyed by Steam app ID.
import fs from 'node:fs/promises';
import path from 'node:path';
import { load } from 'js-yaml';
import type { Manifest, ManifestEntry, ManifestGames, ScanStep } from '../../shared/types.ts';
import { errorMessage } from '../../shared/errors.ts';

export const MANIFEST_URL = 'https://raw.githubusercontent.com/mtkennerly/ludusavi-manifest/refs/heads/data/data/manifest.yaml';
const INDEX_VERSION = 1;
const MIN_GAMES = 1000; // refuse to replace a good index with a truncated download
const STORES = new Set(['steam', 'uplay', 'ea', 'origin']); // launchers a Steam copy may also use

/** The parts of a game's entry in the downloaded list that are used here. */
interface RawRule { tags?: string[]; when?: { os?: string; store?: string }[] }
interface RawGame {
  steam?: { id?: number };
  id?: { steamExtra?: number[] };
  files?: Record<string, RawRule | null>;
  registry?: Record<string, RawRule | null>;
}

interface SavedIndex extends Omit<Manifest, 'error'> { version: number; etag: string | null }

export interface ManifestOptions {
  maxAgeMs?: number;
  force?: boolean;
  url?: string;
  onStep?: (step: ScanStep) => void;
  /** Download the whole list again even if it has not changed. */
  fresh?: boolean;
}

const isSave = (entry: RawRule | null) => !entry?.tags?.length || entry.tags.includes('save');
const fitsSteam = (entry: RawRule | null) => !entry?.when?.length || entry.when.some((w) => !w.store || STORES.has(w.store));

export function buildIndex(text: string): { games: ManifestGames; total: number } {
  const games: ManifestGames = {};
  let total = 0;
  // Each top-level key starts at column 0, so games can be parsed one at a time.
  for (const block of text.split(/\r?\n(?=[^\s#-])/)) {
    if (!/^ {2}(steam|id):/m.test(block)) { if (/^\S.*:\s*(\n|$)/.test(block)) total++; continue; }
    const [name, game] = Object.entries((load(block) ?? {}) as Record<string, RawGame | null>)[0] ?? [];
    if (!name || !game) continue;
    total++;
    const ids = [game.steam?.id, ...(game.id?.steamExtra ?? [])].filter((id): id is number => Number.isInteger(id));
    if (!ids.length) continue;
    const pick = (o: RawGame['files']) => Object.entries(o ?? {}).filter(([, v]) => isSave(v) && fitsSteam(v)).map(([k]) => k);
    const entry: Omit<ManifestEntry, 'primary'> = { name, files: pick(game.files), registry: pick(game.registry) };
    for (const id of ids) (games[id] ??= []).push({ ...entry, primary: id === game.steam?.id });
  }
  return { games, total };
}

async function readCache(file: string): Promise<SavedIndex | null> {
  try {
    const cache = JSON.parse(await fs.readFile(file, 'utf8')) as SavedIndex;
    return cache.version === INDEX_VERSION ? cache : null;
  } catch { return null; }
}

async function refresh({ file, url, onStep, fresh }: { file: string; url: string } & Pick<ManifestOptions, 'onStep' | 'fresh'>): Promise<void> {
  const old = fresh ? null : await readCache(file);
  onStep?.(old ? 'check' : 'download');
  const res = await fetch(url, { headers: old?.etag ? { 'If-None-Match': old.etag } : {}, signal: AbortSignal.timeout(120000) });
  let next: SavedIndex;
  if (res.status === 304 && old) next = { ...old, checkedAt: Date.now() };
  else {
    if (!res.ok) throw new Error(`Save database download failed (HTTP ${res.status})`);
    onStep?.('download');
    const text = await res.text();
    onStep?.('prepare');
    const { games, total } = buildIndex(text);
    if (total < MIN_GAMES) throw new Error('Save database download was incomplete');
    next = { version: INDEX_VERSION, etag: res.headers.get('etag'), checkedAt: Date.now(), total, games };
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(next));
  await fs.rename(`${file}.tmp`, file);
}

/** Loads the cached index, refreshing it when older than maxAgeMs. Falls back to the old copy when offline. */
export async function loadManifest(file: string, { maxAgeMs = 7 * 864e5, force = false, url = MANIFEST_URL, onStep, fresh = false }: ManifestOptions = {}): Promise<Manifest> {
  const old = await readCache(file);
  if (old && !force && Date.now() - old.checkedAt < maxAgeMs) return { ...old, error: null };
  const error = await refresh({ file, url, onStep, fresh }).then(() => null, (e) => errorMessage(e));
  const now = (await readCache(file)) ?? { games: {}, total: 0, checkedAt: 0 };
  return { ...now, error };
}
