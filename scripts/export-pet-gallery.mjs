#!/usr/bin/env node
// Bundle the real desktop renderer and its four local PNG layers. No server,
// network access or sibling files are needed to open the result.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [destination, islandZh, islandEn] = process.argv.slice(2);
if (!destination || Boolean(islandZh) !== Boolean(islandEn)) {
  throw new Error('Usage: node scripts/export-pet-gallery.mjs OUT.html [ISLAND-ZH.png ISLAND-EN.png]');
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../apps/desktop-pet/Resources/pet');
const read = file => readFile(join(root, file), 'utf8');
async function png(file) {
  const bytes = await readFile(file);
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('Invalid PNG: ' + file);
  return 'data:image/png;base64,' + bytes.toString('base64');
}
let html = await read('gallery.html');
const style = await read('gallery.css');
html = html.replace('<link rel="stylesheet" href="gallery.css">', () => '<style>' + style + '</style>');
if (islandZh) {
  const samples = { zh: await png(islandZh), en: await png(islandEn) };
  html = html.replace('</head>', () => '<script>window.YunbaoIslandPreview=' + JSON.stringify(samples) + ';</script></head>');
}
for (const [tag, path] of html.matchAll(/<script src="(js\/[\w-]+\.js)"><\/script>/g)) {
  let js = await read(path);
  if (path === 'js/pixelbao.js') {
    for (const layer of new Set(js.match(/assets\/yunbao\/[\w-]+\.png/g))) {
      const encoded = await png(join(root, layer));
      js = js.replaceAll(layer, () => encoded);
    }
  }
  html = html.replace(tag, () => '<script>\n' + js.replace(/<\/script/gi, '<\\/script') + '\n</script>');
}
if (/assets\/yunbao\/|<script src=|<link rel="stylesheet"/.test(html)) throw new Error('Unresolved gallery resource');
await writeFile(destination, html, {flag: 'wx'});
