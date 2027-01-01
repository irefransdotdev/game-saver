// Anything can be thrown, so errors are read through these.
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** e.g. 'ENOENT', or the exit code of a program as text. Empty when there is none. */
export const errorCode = (e: unknown): string => (e instanceof Error && 'code' in e ? String(e.code ?? '') : '');
