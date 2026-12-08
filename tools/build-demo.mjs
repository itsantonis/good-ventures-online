// Builds dist/demo.html: the whole game in one file, pass-and-play only
// (no server, no rooms). Handy for trying rule changes or showing the game.
//   node tools/build-demo.mjs
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p, enc = 'utf8') => readFileSync(new URL(p, root), enc);

const { outputFiles } = await build({
  entryPoints: [new URL('public/js/app.js', root).pathname],
  bundle: true, format: 'esm', minify: true, write: false, target: 'es2020',
});
const js = outputFiles[0].text;

const b64 = (p) => read(p, null).toString('base64');
let css = read('public/css/style.css')
  .replace("url('../fonts/bricolage-grotesque.woff2')", `url(data:font/woff2;base64,${b64('public/fonts/bricolage-grotesque.woff2')})`)
  .replace("url('../fonts/barlow-condensed-700.woff2')", `url(data:font/woff2;base64,${b64('public/fonts/barlow-condensed-700.woff2')})`);

const icons = {};
for (const f of readdirSync(new URL('public/icons/', root))) {
  if (f.endsWith('.svg')) icons[f.replace('.svg', '')] = `data:image/svg+xml;base64,${b64(`public/icons/${f}`)}`;
}
const csv = read('data/cards.csv');
const safe = (s) => JSON.stringify(s).replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Good Ventures — pass-and-play test</title>
<meta name="claude:search" content="A playable browser version of The Good Ventures, a card game about founding regenerative companies. Three to five seats take turns on one screen: draw and play Audience, Craft, Venture and Principle cards, pitch companies for Support, and cover the Fields of a Global Problem. Sunflower-yellow market board with colour-coded cards.">
<link rel="icon" href="${icons.favicon}">
<style>${css}</style>
</head>
<body>
<div id="app"></div>
<script>window.TGV_CSV=${safe(csv)};window.TGV_ICONS=${safe(icons)};</script>
<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/demo.html', root), html);
console.log(`dist/demo.html written (${(html.length / 1024).toFixed(0)} KB)`);
