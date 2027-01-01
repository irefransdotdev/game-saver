// Finds, downloads and installs newer versions. Where they come from is passed in, so this can be tested without Electron.
import { errorCode } from '../../shared/errors.ts';
import type { UpdateState } from '../../shared/types.ts';

/** The parts of electron-updater this needs. */
export interface UpdateSource {
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
  on(event: 'download-progress', fn: (p: { percent: number }) => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
}

interface Options {
  /** null when this copy cannot update itself, e.g. while developing. */
  source: UpdateSource | null;
  /** Resolves once no backup or restore is running. */
  idle: () => Promise<void>;
  onChange: (now: UpdateState, before: UpdateState) => void;
}

export class Updates {
  state: UpdateState;
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
    this.state = { status: options.source ? 'idle' : 'off', version: null, percent: 0, checkedAt: null };
    options.source?.on('download-progress', (p) => { if (this.state.status === 'downloading') this.#set({ percent: Math.floor(p.percent) }); });
    // Starting the installer reports failure only here. The update stays available, so it can be tried again.
    options.source?.on('error', () => { if (this.state.status === 'installing') this.#set({ status: 'available' }); });
  }

  #is(status: UpdateState['status']): boolean { return this.state.status === status; }

  #set(patch: Partial<UpdateState>): void {
    const before = this.state;
    this.state = { ...before, ...patch };
    this.#options.onChange(this.state, before);
  }

  async check(): Promise<void> {
    const { source } = this.#options;
    if (!source || ['checking', 'downloading', 'installing'].includes(this.state.status)) return;
    const before = this.state.status;
    this.#set({ status: 'checking' });
    try {
      const found = await source.checkForUpdates();
      this.#set({ ...(found?.isUpdateAvailable ? { status: 'available', version: found.updateInfo.version } : { status: 'latest', version: null }), checkedAt: Date.now() });
    } catch (e) {
      this.#set({ status: before }); // an update found earlier is still there
      throw new Error(errorCode(e) === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'
        ? 'The newest release on GitHub cannot be installed from here.'
        : 'Could not check for updates. Check your internet connection, then try again.', { cause: e });
    }
  }

  /** Downloads the update, waits for any backup or restore to finish, then restarts into the new version. */
  async install(): Promise<void> {
    const { source, idle } = this.#options;
    if (!source || this.state.status !== 'available') return;
    this.#set({ status: 'downloading', percent: 0 });
    try { await source.downloadUpdate(); } // also checks the file against the hash in the release
    catch (e) {
      this.#set({ status: 'available' });
      throw new Error('Could not download the update. Check your internet connection, then try again.', { cause: e });
    }
    this.#set({ status: 'installing', percent: 100 });
    await idle(); // the installer closes the app, which must not happen halfway through a backup
    source.quitAndInstall(true, true);
    if (!this.#is('installing')) throw new Error('Could not start the update. Try again, or download it from GitHub.');
  }
}
