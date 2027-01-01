// Everything here can be rebuilt. Backups and settings are never part of the cache.
import fs from 'node:fs';
import path from 'node:path';
import type { LibraryView } from '../../shared/types.ts';

const lastView = (dataDir: string) => path.join(dataDir, 'last-view.json');
const pictures = (dataDir: string) => path.join(dataDir, 'art');

interface SavedView { version: string; steamPath: string; view: LibraryView }

/** What the window showed last time, so the next start can show it at once. Ignored after an app update. */
export function loadLastView(dataDir: string, version: string): Omit<SavedView, 'version'> | null {
  try {
    const saved = JSON.parse(fs.readFileSync(lastView(dataDir), 'utf8')) as SavedView;
    if (saved.version !== version || !Array.isArray(saved.view.games)) return null;
    return { steamPath: saved.steamPath, view: { ...saved.view, games: saved.view.games.map((g) => ({ ...g, running: false })) } };
  } catch { return null; }
}

/** Written only when something changed. */
export async function saveLastView(dataDir: string, version: string, steamPath: string, view: LibraryView): Promise<void> {
  const file = lastView(dataDir), text = JSON.stringify({ version, steamPath, view });
  if (await fs.promises.readFile(file, 'utf8').catch(() => '') === text) return;
  await fs.promises.writeFile(`${file}.tmp`, text);
  await fs.promises.rename(`${file}.tmp`, file);
}

export async function cacheSize(dataDir: string): Promise<number> {
  const names = await fs.promises.readdir(pictures(dataDir)).catch((): string[] => []);
  const files = [lastView(dataDir), path.join(dataDir, 'save-database.json'), ...names.map((n) => path.join(pictures(dataDir), n))];
  const sizes = await Promise.all(files.map((f) => fs.promises.stat(f).then((s) => s.size, () => 0)));
  return sizes.reduce((a, b) => a + b, 0);
}

/** The save list is not deleted here: it is replaced once a new copy has arrived, so clearing works offline too. */
export async function clearCache(dataDir: string): Promise<void> {
  await fs.promises.rm(lastView(dataDir), { force: true });
  await fs.promises.rm(pictures(dataDir), { recursive: true, force: true });
}
