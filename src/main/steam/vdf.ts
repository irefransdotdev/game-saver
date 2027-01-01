// Parser for Valve's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf, remotecache.vdf).
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', '\\': '\\', '"': '"' };

export type VdfValue = string | number | VdfObject;
export interface VdfObject { [key: string]: VdfValue | undefined }

export const isObject = (v: unknown): v is VdfObject => typeof v === 'object' && v !== null;

export function parseVdf(text: string): VdfObject {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  function token(): { brace: string } | { value: string } | null {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else break;
    }
    if (i >= text.length) return null;
    const c = text[i];
    if (c === '{' || c === '}') { i++; return { brace: c }; }
    let value = '';
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && text[i + 1] in ESCAPES) { value += ESCAPES[text[i + 1]]; i += 2; }
        else value += text[i++];
      }
      if (i >= text.length) throw new Error('VDF: unterminated string');
      i++;
      return { value };
    }
    while (i < text.length && !/[\s{}"]/.test(text[i])) value += text[i++];
    return { value };
  }

  function object(top: boolean): VdfObject {
    const out: VdfObject = Object.create(null);
    for (;;) {
      const key = token();
      if (!key) { if (top) return out; throw new Error('VDF: missing }'); }
      if ('brace' in key) {
        if (key.brace === '{') throw new Error('VDF: unexpected {');
        if (top) throw new Error('VDF: unexpected }');
        return out;
      }
      const val = token();
      if (!val || ('brace' in val && val.brace === '}')) throw new Error('VDF: missing value');
      out[key.value] = 'brace' in val ? object(false) : val.value;
    }
  }
  return object(true);
}

/** Case-insensitive property lookup; Steam is inconsistent about key casing. */
export function get(obj: VdfValue | null | undefined, name: string): VdfValue | undefined {
  if (!isObject(obj)) return undefined;
  if (name in obj) return obj[name];
  const key = Object.keys(obj).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : obj[key];
}

/** Like get, for a value that should be a group of other values. */
export function getObject(obj: VdfValue | null | undefined, name: string): VdfObject {
  const value = get(obj, name);
  return isObject(value) ? value : {};
}

/** Like get, for a value that should be text. Empty when it is missing. */
export function getText(obj: VdfValue | null | undefined, name: string): string {
  const value = get(obj, name);
  return value === undefined || isObject(value) ? '' : String(value);
}
