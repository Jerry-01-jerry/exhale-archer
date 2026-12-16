#!/usr/bin/env node
// One-command demo recording on a headless Linux box: Xvfb + Chromium (Playwright) + ffmpeg x11grab.
//
//   node scripts/record-demo.mjs --mode sim               # dry run, no key, no SDK
//   node scripts/record-demo.mjs --mode file --clip 1020_IriunWebcam_before.mp4
//
// Flow on screen: consent screen (box ticked visibly) -> chosen mode -> one 10-arrow round -> end-of-round card.
// Output: demo-out/exhale-archer-<mode>-<timestamp>.mp4 (H.264, yuv420p, +faststart; a NEW name every run).
// The API key is never read or printed here: server.mjs loads it from .env / the environment as usual.
//
// Options (env or flags):
//   --mode sim|file|camera   --clip <file in media/>   --max-sec 150 (hard stop)   --hold-sec 7 (end card)
//   --space-on-steady        press Space when the crosshair is STEADY (max once per 3.5 s). Use only if the SDK's
//                            BLINKING never fires on the clip, and say so in the post.
//   PLAYWRIGHT_CORE=<path to playwright-core>  CHROME=<chromium executable>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const flag = (name) => args.includes(`--${name}`);
const MODE = opt('mode', 'sim');
const CLIP = opt('clip', '1020_IriunWebcam_before.mp4');
const MAX_SEC = Number(opt('max-sec', 150));
const HOLD_SEC = Number(opt('hold-sec', 7));
const SPACE_ON_STEADY = flag('space-on-steady');
const PORT = Number(opt('port', 8091));
const W = 1600, H = 900, DISPLAY = `:${opt('display', '97')}`;

const PW = process.env.PLAYWRIGHT_CORE || path.join(process.env.HOME, 'workspace/ui-mockups/office3d/node_modules/playwright-core');
const CHROME = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1140/chrome-linux/chrome');
if (!['sim', 'file', 'camera'].includes(MODE)) throw new Error('--mode must be sim, file or camera');

const d0 = new Date(), z = (n) => String(n).padStart(2, '0');   // local time, new name every run
const stamp = `${d0.getFullYear()}${z(d0.getMonth() + 1)}${z(d0.getDate())}-${z(d0.getHours())}${z(d0.getMinutes())}${z(d0.getSeconds())}`;
const outDir = path.join(ROOT, 'demo-out');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `exhale-archer-${MODE}-${stamp}.mp4`);
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[record ${new Date().toISOString().slice(11, 19)}]`, ...a);

function run(cmd, argv, extraEnv = {}) {
  const p = spawn(cmd, argv, { cwd: ROOT, env: { ...process.env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
  procs.push(p);
  return p;
}
async function cleanup() {
  for (const p of procs.reverse()) { try { p.kill('SIGTERM'); } catch {} }
}

const { chromium } = await import(pathToFileURL(path.join(PW, 'index.mjs')).href).catch(async () => import(pathToFileURL(path.join(PW, 'index.js')).href));

let browser;
try {
  const xvfb = run('Xvfb', [DISPLAY, '-screen', '0', `${W}x${H + 120}x24`, '-nolisten', 'tcp']);
  await sleep(800);
  if (xvfb.exitCode != null) throw new Error('Xvfb did not start');

  const server = run('node', ['server.mjs'], { PORT: String(PORT) });
  server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  server.stderr.on('data', (d) => { const s = String(d); if (!/^[WI]\d{4}/.test(s)) process.stderr.write(`[server] ${s}`); });
  await sleep(1200);

  browser = await chromium.launch({
    executablePath: CHROME, headless: false,
    env: { ...process.env, DISPLAY },
    args: [`--window-size=${W},${H + 120}`, '--window-position=0,0', '--no-first-run', '--disable-infobars',
      '--hide-scrollbars', '--force-device-scale-factor=1', '--no-proxy-server'],
  });
  const page = await (await browser.newContext({ viewport: null })).newPage();
  // Size the real window so the page area is exactly W x H (the browser bar is cropped out of the capture).
  { const cdp = await page.context().newCDPSession(page);
    const bar = await page.evaluate(() => window.outerHeight - window.innerHeight);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: W, height: H + bar } }); }
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  
  await sleep(700);

  // Capture fast (ultrafast, near-lossless) so x11grab keeps real time on a small VM; encode the final file afterwards.
  const chromeBar = await page.evaluate(() => window.outerHeight - window.innerHeight);
  log('page area', await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`), 'bar', chromeBar);
  const raw = out.replace(/\.mp4$/, '.raw.mkv');
  const ff = run('ffmpeg', ['-y', '-loglevel', 'error', '-thread_queue_size', '1024', '-f', 'x11grab', '-video_size', `${W}x${H}`,
    '-framerate', '30', '-draw_mouse', '0', '-i', `${DISPLAY}.0+0,${chromeBar}`, '-c:v', 'libx264', '-preset', 'ultrafast',
    '-crf', '8', '-pix_fmt', 'yuv444p', raw]);
  const t0 = Date.now();
  log('recording ->', path.relative(ROOT, out));

  await sleep(3500);                                  // read the consent text
  await page.check('#agree'); await sleep(1200);
  if (MODE === 'sim') await page.click('#btnSim');
  else if (MODE === 'camera') await page.click('#btnCamera');
  else { await page.selectOption('#clip', CLIP); await sleep(600); await page.click('#btnFile'); }

  await page.waitForSelector('#game:not(.hidden)', { timeout: 15000 });
  let lastSpace = 0, firstPacketSec = null;
  while ((Date.now() - t0) / 1000 < MAX_SEC) {
    const st = await page.evaluate(() => ({ ...window.__archer, steady: document.getElementById('steady').textContent,
      hint: document.getElementById('hint').textContent, game: !document.getElementById('game').classList.contains('hidden') }));
    if (firstPacketSec == null && st.packets > 0) { firstPacketSec = (Date.now() - t0) / 1000; log(`first packet at ${firstPacketSec.toFixed(1)} s`); }
    if (st.done) break;
    if (!st.game) { log('game screen closed early:', st.hint); break; }
    if (SPACE_ON_STEADY && st.steady.startsWith('STEADY') && Date.now() - lastSpace > 3500) {
      await page.keyboard.press('Space'); lastSpace = Date.now();
    }
    await sleep(150);
  }
  await sleep(500);
  const fin = await page.evaluate(() => ({ ...window.__archer, live: document.getElementById('live').textContent,
    total: document.getElementById('sumTotal').textContent, hint: document.getElementById('hint').textContent }));
  await sleep(HOLD_SEC * 1000);                       // end-of-round card
  ff.stdin.write('q'); ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  const wallSec = (Date.now() - t0) / 1000;
  log('encoding final mp4 ...');
  await new Promise((resolve, reject) => {
    const enc = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-c:v', 'libx264', '-preset', 'slow', '-crf', '16',
      '-vf', 'format=yuv420p', '-color_range', 'tv', '-movflags', '+faststart', '-an', out], { stdio: 'inherit' });
    enc.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg encode failed'))));
  });
  fs.rmSync(raw, { force: true });
  log('done:', JSON.stringify({ arrows: fin.shots, done: fin.done, score: fin.total, sdkSignal: fin.live, hint: fin.hint,
    pageErrors: consoleErrors.length, wallSeconds: wallSec.toFixed(1) }));
  if (consoleErrors.length) log('page errors:', consoleErrors.join(' | '));
  console.log(out);
} finally {
  if (browser) await browser.close().catch(() => {});
  await cleanup();
}
