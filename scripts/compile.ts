// Turns the TypeScript in src into the JavaScript that Electron runs, in out.  npm run compile
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

const started = Date.now();
try {
  for (const project of ['tsconfig.build.json', 'src/renderer/tsconfig.json']) execFileSync(process.execPath, [tsc, '-p', project], { cwd: root, stdio: 'inherit' });
} catch { process.exit(1); } // tsc has already printed what is wrong
for (const file of ['index.html', 'style.css', 'overlay.html', 'overlay.css']) fs.copyFileSync(path.join(root, 'src', 'renderer', file), path.join(root, 'out', 'renderer', file));

// Files are replaced in place, so a copy of the app that is open keeps working. Only leftovers of deleted source files go.
for (const e of fs.readdirSync(path.join(root, 'out'), { recursive: true, withFileTypes: true })) {
  const file = path.join(e.parentPath, e.name);
  if (e.name.endsWith('js') && fs.statSync(file).mtimeMs < started - 1000) fs.rmSync(file);
}
