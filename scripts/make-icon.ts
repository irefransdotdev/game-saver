// Draws resources/icon.png and icon.ico.  npx electron scripts/make-icon.ts
import { app, BrowserWindow, nativeImage } from 'electron';
import type { NativeImage } from 'electron';
import fs from 'node:fs';
import { ICONS } from '../src/renderer/icons.ts';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<path d="M44 20h140l52 52v140a24 24 0 0 1-24 24H44a24 24 0 0 1-24-24V44a24 24 0 0 1 24-24z" fill="#5cb3ff"/>
<path d="M72 20h92v56a8 8 0 0 1-8 8H80a8 8 0 0 1-8-8z" fill="#06121f"/><rect x="128" y="32" width="22" height="38" rx="4" fill="#5cb3ff"/>
<rect x="52" y="116" width="152" height="120" rx="10" fill="#06121f"/>
<path d="M84 160h18v-18h20v18h18v20h-18v18h-20v-18H84z" fill="#fff"/><circle cx="164" cy="186" r="12" fill="#fff"/><circle cx="184" cy="156" r="12" fill="#fff"/></svg>`;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 256, height: 256, useContentSize: true, frame: false, transparent: true, show: false, webPreferences: { offscreen: true } });
  const draw = async (image: string) => {
    await w.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;overflow:hidden">${image}`)}`);
    await new Promise<void>((r) => { setTimeout(r, 300); });
    return nativeImage.createFromBuffer((await w.webContents.capturePage()).toPNG()).resize({ width: 256, height: 256 });
  };
  const big = await draw(svg);
  const ico = (image: NativeImage, sizes: number[]) => {
  const pngs = sizes.map((s): [number, Buffer] => [s, image.resize({ width: s, height: s, quality: 'best' }).toPNG()]);
  const head = Buffer.alloc(6 + 16 * pngs.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(([s, p], i) => { const o = 6 + i * 16; head[o] = s % 256; head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(p.length, o + 8); head.writeUInt32LE(off, o + 12); off += p.length; });
  return Buffer.concat([head, ...pngs.map(([, p]) => p)]);
  };
  fs.writeFileSync('resources/icon.ico', ico(big, [16, 20, 24, 32, 48, 64, 256]));
  // Tray versions: the same icon with a status dot.
  for (const [name, color] of Object.entries({ on: '#3fd06a', busy: '#ffb020', paused: '#9aa4b2', error: '#ff4d42' })) {
    const dot = `<circle cx="188" cy="188" r="66" fill="#10141a"/><circle cx="188" cy="188" r="50" fill="${color}"/></svg>`;
    fs.writeFileSync(`resources/tray-${name}.ico`, ico(await draw(svg.replace('</svg>', dot)), [16, 20, 24, 32, 48]));
  }
  // Tray menu pictures, one file per screen scale.
  fs.mkdirSync('resources/menu', { recursive: true });
  const shapes: Record<string, string> = { dotOn: '#3fd06a', dotBusy: '#ffb020', dotPaused: '#9aa4b2', dotError: '#ff4d42' };
  for (const k in shapes) shapes[k] = `<circle cx="12" cy="12" r="6" fill="${shapes[k]}"/>`;
  for (const k of ['open', 'save', 'folder', 'pause', 'play', 'settings', 'quit', 'ok', 'import', 'rescan'] as const) shapes[k] = `<path d="${ICONS[k]}" fill="none" stroke="#dfe5ec" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  for (const [name, shape] of Object.entries(shapes)) {
    const image = await draw(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 24 24">${shape}</svg>`);
    for (const scale of [1, 1.25, 1.5, 2]) fs.writeFileSync(`resources/menu/${name}${scale === 1 ? '' : `@${scale}x`}.png`, image.resize({ width: 16 * scale, height: 16 * scale, quality: 'best' }).toPNG());
  }
  fs.writeFileSync('resources/icon.png', big.toPNG());
  app.exit();
});
