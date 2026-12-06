// Renders scenes with headless Chrome, frame by frame.
//   node render.mjs --scene ex-squat --stills 0,0.6,1.2 --out out/stills      -> PNG stills for review
//   node render.mjs --scene ex-squat --from 0 --to 5 --out out/squat.mp4      -> 1080x1920 @30 fps H.264
//   node render.mjs --shot rig --from 0 --to 1.6 --out out/rig.mov            -> ProRes 4444 WITH ALPHA (transparent page background)
// For stills the scene is stepped from its t0 up to each moment, so accumulated state is correct.
// Chrome path: set CHROME_PATH, otherwise the default Windows install path is used. ffmpeg must be on PATH.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = HERE;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FPS = 30;

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const stills = arg('stills');
const only = arg('scene');
const query = arg('query', '') || (arg('shot') ? 'shot=' + arg('shot') : '');   // e.g. --query shot=rig
const from = parseFloat(arg('from', '0')), to = parseFloat(arg('to', '0'));
const out = path.resolve(HERE, arg('out', stills ? 'out/stills' : 'out/gfx.mp4'));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--hide-scrollbars', '--force-device-scale-factor=1', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
page.on('console', (m) => { if (['error', 'warn'].includes(m.type())) console.log('[page]', m.type(), m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
await page.goto(`http://127.0.0.1:${port}/index.html?${only ? 'scene=' + only + '&' : ''}${query}`, { waitUntil: 'networkidle0', timeout: 120000 });
await page.waitForFunction('window.READY || window.READY_ERROR', { timeout: 120000 });
const err = await page.evaluate('window.READY_ERROR');
if (err) { console.error(err); process.exit(1); }
// --cues a,b,c : writes the CUES exported by the given shots (in edit order) to --out (json) and exits
if (arg('cues')) {
  const ids = [...new Set(arg('cues').split(','))];
  const res = await page.evaluate(async (ids) => { const o = {}; for (const id of ids) { try { o[id] = (await import(`./shots/${id}.js`)).CUES || []; } catch (e) { o[id] = { error: e.message }; } } return o; }, ids);
  fs.writeFileSync(out, JSON.stringify(res, null, 1)); console.log('cues ->', out);
  await browser.close(); server.close(); process.exit(0);
}
const scenes = await page.evaluate('window.SCENES');
console.log('scenes:', scenes.map((s) => `${s.n} ${s.t0}-${s.t1}`).join(' | '));

const shot = () => page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1080, height: 1920 }, captureBeyondViewport: false, omitBackground: true });

if (stills) {
  fs.mkdirSync(out, { recursive: true });
  const ts = stills.split(',').map(Number).sort((a, b) => a - b);
  const start = Math.min(...scenes.map((s) => s.t0), ts[0]);
  let t = Math.floor(start * FPS) / FPS;
  for (const ts1 of ts) {
    while (t < ts1 - 1e-6) { await page.evaluate((x) => window.seek(x), t); t += 1 / FPS; }
    await page.evaluate((x) => window.seek(x), ts1);
    const f = path.join(out, `${query ? query.replace(/[^a-z0-9]/gi, '_') + '_' : ''}${only ? only + '_' : ''}${ts1.toFixed(2)}.png`);
    fs.writeFileSync(f, await shot());
    console.log('still', f);
  }
} else {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const n = Math.round((to - from) * FPS);
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-', ...(out.endsWith('.mov') ? ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16'] : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p']), out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    await page.evaluate((x) => window.seek(x), from + i / FPS);
    const buf = await shot();
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 30 === 0) console.log(`frame ${i}/${n}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  console.log('done', out);
}
await browser.close();
server.close();
