// Read-only check: lists what the locator finds on this PC.  node scripts/probe.ts [cacheFile]
import { readSystemEnv, registry, readRunningApps } from '../src/main/system/windows.ts';
import { readAppInfo } from '../src/main/steam/appinfo.ts';
import { readInstalledGames, readRememberedIds, rememberedGames } from '../src/main/steam/library.ts';
import { loadManifest } from '../src/main/data/manifest.ts';
import { locateSaves } from '../src/main/engine/locate.ts';
const t = (l: string, since: number) => console.log(`[${l} ${Date.now() - since} ms]`);
let s = Date.now(); const env = await readSystemEnv(); t('env', s);
if (!env.steamPath) throw new Error('Steam was not found on this PC.');
s = Date.now(); const info = await readAppInfo(env.steamPath); t(`appinfo ${info.apps.size} warning=${info.warning}`, s);
s = Date.now(); const man = await loadManifest(process.argv[2] ?? 'manifest-index.json'); t(`manifest ${man.total} error=${man.error}`, s);
console.log('running', [...await readRunningApps()]);
s = Date.now();
const installed = await readInstalledGames(env.steamPath, info.apps);
for (const g of [...installed, ...rememberedGames(await readRememberedIds(env.steamPath), info.apps, man.games, installed)]) {
  const r = await locateSaves(g, env, { ufs: info.apps.get(g.appid)?.ufs, manifest: man.games[g.appid], registry });
  const mb = r.files.reduce((a, f) => a + f.size, 0) / 1048576;
  console.log(`${g.installPath ? '' : 'UNINSTALLED '}${g.appid} ${g.name} [${g.aliases}] files=${r.files.length} MB=${mb.toFixed(1)} reg=${r.registry.length} skipped=${r.skipped.length}`);
  for (const f of r.folders) console.log('     ', f.path.replace(env.home, '~'), f.sources.join(', '));
}
t('locate', s);
