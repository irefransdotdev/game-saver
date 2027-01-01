// Opening and choosing folders.
import { dialog, shell } from 'electron';
import fs from 'node:fs/promises';
import { openedWindow } from './window.ts';

export async function pickFolder(title: string, defaultPath: string): Promise<string | null> {
  const r = await dialog.showOpenDialog(openedWindow(), { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
}

export async function openFolder(dir: string | undefined): Promise<void> {
  // Only ever opens folders, never files, so nothing can be launched by accident.
  if (!dir || !(await fs.stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error('That folder does not exist yet.');
  const error = await shell.openPath(dir);
  if (error) throw new Error(error);
}
