// Windows shows the name and icon stored inside the program file, which for Electron is "Electron".
// This labels our own copy. It runs before `npm start` and does nothing when already done.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rcedit } from 'rcedit';
import { errorMessage } from '../src/shared/errors.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'node_modules', 'electron', 'dist');
const exe = path.join(dist, 'electron.exe');
const marker = path.join(dist, 'game-saver-label.txt');

try {
  for (const f of await fs.readdir(dist)) if (/^electron\.old-\d+\.exe$/.test(f)) await fs.rm(path.join(dist, f), { force: true }).catch(() => {}); // still open: next time
  const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const sign = async () => { const s = await fs.stat(exe); return `${version} ${s.size} ${Math.trunc(s.mtimeMs)}`; };
  if (await fs.readFile(marker, 'utf8').catch(() => '') !== await sign()) {
    const work = path.join(dist, 'electron.new.exe');
    await fs.copyFile(exe, work);
    await rcedit(work, {
      icon: path.join(root, 'resources', 'icon.ico'),
      'version-string': { FileDescription: 'Game Saver', ProductName: 'Game Saver', CompanyName: 'Game Saver' },
    });
    // A running program cannot be overwritten but can be renamed, so an open Game Saver keeps working.
    const old = path.join(dist, `electron.old-${Date.now()}.exe`);
    await fs.rename(exe, old);
    try { await fs.rename(work, exe); } catch (e) { await fs.rename(old, exe); throw e; }
    await fs.writeFile(marker, await sign());
    await fs.rm(old, { force: true }).catch(() => {});
    console.log('Labelled the app as Game Saver');
  }
} catch (e) {
  console.warn(`Could not label the app, so Task Manager may call it Electron: ${errorMessage(e)}`); // cosmetic: never block starting
}
