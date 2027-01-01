// Puts a Game Saver shortcut on the desktop.  npm run shortcut
import { app, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
app.whenReady().then(() => {
  const link = path.join(app.getPath('desktop'), 'Game Saver.lnk');
  const ok = shell.writeShortcutLink(link, 'create', {
    target: process.execPath, args: `"${root}"`, cwd: root, icon: path.join(root, 'resources', 'icon.ico'), iconIndex: 0,
    description: 'Back up and restore Steam game saves', appUserModelId: 'GameSaver.Desktop',
  });
  console.log(ok ? `Created ${link}` : 'Could not create the shortcut');
  app.exit(ok ? 0 : 1);
});
