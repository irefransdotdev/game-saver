// Notices when a Steam game starts or closes by polling the flags Steam keeps in the registry.
import { EventEmitter } from 'node:events';
import type { LocatedSaves } from '../../shared/types.ts';

interface WatcherEvents { started: [appid: number]; exited: [appid: number] }

export class GameWatcher extends EventEmitter<WatcherEvents> {
  running = new Set<number>();
  readonly intervalMs: number;
  readonly readRunning: () => Promise<Set<number>>;
  #active = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(readRunning: () => Promise<Set<number>>, intervalMs = 5000) {
    super();
    this.readRunning = readRunning;
    this.intervalMs = intervalMs;
  }
  start() { if (!this.#active) { this.#active = true; this.#loop(); } }
  stop() { this.#active = false; clearTimeout(this.#timer); }
  async #loop() {
    await this.poll();
    if (this.#active) this.#timer = setTimeout(() => this.#loop(), this.intervalMs);
  }
  async poll() {
    let now;
    try { now = await this.readRunning(); } catch { return; } // a failed read must not look like an exit
    const before = this.running;
    this.running = now;
    for (const id of now) if (!before.has(id)) this.emit('started', id);
    for (const id of before) if (!now.has(id)) this.emit('exited', id);
  }
}

export interface SettleOptions { intervalMs?: number; maxMs?: number }

/** Waits until scan() gives the same answer twice in a row, so late save writes are included. */
export async function waitUntilSettled<T extends LocatedSaves>(scan: () => Promise<T>, { intervalMs = 3000, maxMs = 60000 }: SettleOptions = {}): Promise<T> {
  const sign = (r: T) => r.files.map((f) => `${f.abs}|${f.size}|${f.mtimeMs}`).join('\n');
  const end = Date.now() + maxMs;
  let last = await scan();
  while (Date.now() < end) {
    await new Promise<void>((r) => { setTimeout(r, intervalMs); });
    const next = await scan();
    if (sign(next) === sign(last)) return next;
    last = next;
  }
  return last;
}
