// Game images: Steam's local cache first, then our own saved copies, then Steam's public image server.
import fs from 'node:fs/promises';
import path from 'node:path';

export type ArtKind = 'header' | 'hero';
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const LOCAL: Record<ArtKind, string[]> = {
  header: ['header.jpg', 'library_header.jpg', 'library_hero.jpg'],
  hero: ['library_hero.jpg', 'header.jpg', 'library_header.jpg'],
};
const CDN = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps';
const MAX_BYTES = 8 * 1048576;
const RETRY_MS = 10 * 60000;

const isImage = (b: Buffer) => b.length > 100 && ((b[0] === 0xff && b[1] === 0xd8) || b.subarray(1, 4).toString() === 'PNG');

export class ArtStore {
  #jobs = new Map<string, Promise<string | null>>();
  #missed = new Map<string, number>();
  readonly #steamPath: string;
  readonly #cacheDir: string;
  readonly #fetch: FetchFn;

  constructor({ steamPath, cacheDir, fetchFn = fetch }: { steamPath: string; cacheDir: string; fetchFn?: FetchFn }) {
    this.#steamPath = steamPath;
    this.#cacheDir = cacheDir;
    this.#fetch = fetchFn;
  }

  /** Path of an image file for the game, or null. */
  async get(appid: number, kind: ArtKind): Promise<string | null> {
    const dir = path.join(this.#steamPath, 'appcache', 'librarycache', String(appid));
    const files = await fs.readdir(dir, { recursive: true }).catch((): string[] => []);
    for (const name of LOCAL[kind]) {
      const hit = files.find((f) => path.basename(f).toLowerCase() === name);
      if (hit) return path.join(dir, hit);
    }
    const saved = path.join(this.#cacheDir, `${appid}-${kind}.jpg`);
    if (await fs.access(saved).then(() => true, () => false)) return saved;
    if (Date.now() - (this.#missed.get(saved) ?? -Infinity) < RETRY_MS) return null;
    let job = this.#jobs.get(saved);
    if (!job) {
      job = this.#download(appid, kind, saved).finally(() => this.#jobs.delete(saved));
      this.#jobs.set(saved, job);
    }
    return job;
  }

  async #download(appid: number, kind: ArtKind, saved: string): Promise<string | null> {
    const sources = [
      ...(kind === 'hero' ? [() => `${CDN}/${appid}/library_hero.jpg`] : []),
      () => this.#storeHeader(appid), // knows the current image when its address is not the usual one
      () => `${CDN}/${appid}/header.jpg`,
    ];
    for (const source of sources) {
      try {
        const url = await source();
        if (!url) continue;
        const res = await this.#fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!res.ok || Number(res.headers.get('content-length')) > MAX_BYTES) continue;
        const data = Buffer.from(await res.arrayBuffer());
        if (!isImage(data) || data.length > MAX_BYTES) continue;
        await fs.mkdir(this.#cacheDir, { recursive: true });
        await fs.writeFile(`${saved}.tmp`, data);
        await fs.rename(`${saved}.tmp`, saved);
        return saved;
      } catch { /* offline or blocked: try the next source */ }
    }
    this.#missed.set(saved, Date.now());
    return null;
  }

  async #storeHeader(appid: number): Promise<string | null> {
    const res = await this.#fetch(`https://store.steampowered.com/api/appdetails?appids=${appid}&filters=basic`, { signal: AbortSignal.timeout(10000) });
    const url = new URL((await res.json() as Record<number, { data: { header_image: string } }>)[appid].data.header_image);
    return url.protocol === 'https:' && url.hostname.endsWith('.steamstatic.com') ? url.href : null;
  }
}
