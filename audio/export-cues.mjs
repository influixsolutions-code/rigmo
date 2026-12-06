// Exports the SFX cues a scene animates: loads the scene page in headless Chrome and reads
// window.CUES ([{t, kind}]) and window.END (duration in s), then writes <reel_dir>/cues.json and end.txt.
//   node export-cues.mjs "http://127.0.0.1:8080/index.html?scene=reel20" example
// The scene pushes a cue whenever it animates something that should make a sound (a card pops, a counter ticks,
// x-ray switches on), so sound design follows the animation automatically when the timing changes.
import fs from 'node:fs'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
const [url, dir = '.'] = process.argv.slice(2);
if (!url) { console.error('usage: node export-cues.mjs <scene url> <reel_dir>'); process.exit(1); }
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage(); await page.setViewport({ width: 1080, height: 1920 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url, { waitUntil: 'networkidle0', timeout: 120000 });
await page.waitForFunction('window.READY || window.READY_ERROR', { timeout: 120000 });
const err = await page.evaluate('window.READY_ERROR'); if (err) { console.error(err); process.exit(1); }
const cues = await page.evaluate('window.CUES'); const end = await page.evaluate('window.END');
fs.writeFileSync(path.join(dir, 'end.txt'), String(end));
fs.writeFileSync(path.join(dir, 'cues.json'), JSON.stringify(cues).replace(/},{/g, '},\n{') + '\n');
const kinds = {}; for (const c of cues) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
console.log('cues', cues.length, kinds, 'end', end);
await browser.close();
