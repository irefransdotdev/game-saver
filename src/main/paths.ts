import path from 'node:path';

/** The out folder when running; its parent holds resources. */
const out = path.join(import.meta.dirname, '..');

export const resource = (file: string) => path.join(out, '..', 'resources', file);
export const PRELOAD = path.join(out, 'preload', 'index.cjs');
export const PAGE = path.join(out, 'renderer', 'index.html');
export const OVERLAY_PAGE = path.join(out, 'renderer', 'overlay.html');
