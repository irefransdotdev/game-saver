// Reads the two big sources in a short-lived thread. Its memory is given back to Windows when it ends,
// so the app that stays in the background only keeps the few entries it needs.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readAppInfo } from '../steam/appinfo.ts';
import { loadManifest } from './manifest.ts';
import type { AppInfoResult } from '../steam/appinfo.ts';
import type { ManifestOptions } from './manifest.ts';
import type { Manifest, ScanStep } from '../../shared/types.ts';
import { errorMessage } from '../../shared/errors.ts';

type Task = { kind: 'appinfo'; steamPath: string } | { kind: 'manifest'; file: string; options: ManifestOptions; ids: number[] };
type Answer = { step: ScanStep } | { error: string } | { value: unknown };

async function work(task: Task, answer: (a: Answer) => void): Promise<unknown> {
  if (task.kind === 'appinfo') return readAppInfo(task.steamPath);
  const { games, ...rest } = await loadManifest(task.file, { ...task.options, onStep: (step) => answer({ step }) });
  return { ...rest, games: Object.fromEntries(task.ids.filter((id) => games[id]).map((id) => [id, games[id]])) };
}

if (!isMainThread && workerData?.gameSaverTask) {
  const answer = (a: Answer) => parentPort?.postMessage(a);
  work(workerData.gameSaverTask, answer).then((value) => answer({ value }), (e) => answer({ error: errorMessage(e) }));
}

function inWorker<T>(task: Task, onStep?: (step: ScanStep) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { gameSaverTask: task } });
    worker.on('message', (a: Answer) => {
      if ('step' in a) onStep?.(a.step);
      else if ('error' in a) reject(new Error(a.error));
      else resolve(a.value as T);
    });
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Reading game data stopped early')));
  });
}

export const readAppInfoInWorker = (steamPath: string) => inWorker<AppInfoResult>({ kind: 'appinfo', steamPath });
/** The save database, limited to the given app IDs. */
export const loadManifestInWorker = (file: string, options: ManifestOptions, ids: number[], onStep?: (step: ScanStep) => void) => (
  inWorker<Manifest>({ kind: 'manifest', file, options, ids }, onStep));
