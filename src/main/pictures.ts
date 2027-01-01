// Game pictures for the window: art://game/<appid>/<header|hero>
import { app, net, protocol } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { state } from './state.ts';
import { ArtStore } from './steam/art.ts';
import type { ArtKind } from './steam/art.ts';

let artStore: ArtStore | null = null;

async function serveArt(request: Request): Promise<Response> {
  const m = /^art:\/\/game\/(\d+)\/(header|hero)$/.exec(request.url);
  const steamPath = state.engine.env?.steamPath ?? state.last?.steamPath;
  if (m && steamPath) {
    artStore ??= new ArtStore({ steamPath, cacheDir: path.join(app.getPath('userData'), 'art') });
    const file = await artStore.get(Number(m[1]), m[2] as ArtKind);
    if (file) return net.fetch(pathToFileURL(file).href);
  }
  return new Response(null, { status: 404 });
}

/** Must run before the app is ready. */
export const allowPictures = () => protocol.registerSchemesAsPrivileged([{ scheme: 'art', privileges: { standard: true, secure: true } }]);
export const servePictures = () => protocol.handle('art', serveArt);
/** After the saved pictures are deleted, so they are looked up again. */
export const forgetPictures = () => { artStore = null; };
