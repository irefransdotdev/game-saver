// Opening and choosing folders.
import { dialog, shell } from 'electron';
import fs from 'node:fs/promises';
import { state } from './state.ts';
import { openedWindow } from './window.ts';

export async function pickFolder(title: string, defaultPath: string): Promise<string | null> {
  const r = await dialog.showOpenDialog(openedWindow(), { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
}

/** Lets the user show where a game keeps its saves. False when cancelled. */
export async function locateSaves(appid: number): Promise<boolean> {
  const dir = await pickFolder('Choose the folder that holds this game\'s saves', state.engine.env.home);
  if (dir) await state.engine.addFolder(appid, dir);
  return Boolean(dir);
}

export async function openFolder(dir: string | undefined): Promise<void> {
  // Only ever opens folders, never files, so nothing can be launched by accident.
  if (!dir || !(await fs.stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error('That folder does not exist yet.');
  const error = await shell.openPath(dir);
  if (error) throw new Error(error);
}
