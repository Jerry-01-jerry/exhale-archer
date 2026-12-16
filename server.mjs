// Exhale Archer local server: runs the SmartSpectra SDK on this machine and streams
// normalised signals to the game page (http://127.0.0.1:8090) over Server-Sent Events.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeMetrics } from './lib/signals.mjs';
import { Simulator } from './lib/sim.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8090);
const HOST = '127.0.0.1'; // local only: nothing is reachable from other machines

function loadDotenv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadDotenv();
loadDotenv(path.join(ROOT, 'key.txt')); // visible alternative to .env (Finder hides dotfiles)

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

let session = null; // { kind, stop: async () => void }

async function stopSession({ silent = false } = {}) {
  const s = session;
  session = null;
  if (s) { try { await s.stop(); } catch (e) { console.error('stop failed', e.message); } }
  if (!silent) broadcast('status', { state: 'stopped' });
}

function startSim() {
  const sim = new Simulator();
  const timer = setInterval(() => broadcast('frame', sim.step()), sim.stepMs);
  session = { kind: 'sim', stop: async () => clearInterval(timer) };
  broadcast('status', { state: 'running', source: 'sim' });
}

async function startSdk(kind, clipPath) {
  const apiKey = process.env.SMARTSPECTRA_API_KEY;
  if (!apiKey) throw new Error('SMARTSPECTRA_API_KEY is not set (put it in .env)');
  const ss = await import('@smartspectra/node-sdk');
  const { SmartSpectraSDK, CameraSelection, MetricType, breathingMetrics, cardioMetrics, faceMetrics, decodeMetrics } = ss;

  const lean = [...breathingMetrics, MetricType.PULSE_RATE, MetricType.BLINKING];
  const full = [...breathingMetrics, ...cardioMetrics, ...faceMetrics];
  let sdk;
  for (const requestedMetrics of [lean, full]) {
    sdk = new SmartSpectraSDK({ apiKey, requestedMetrics, enableTelemetry: false });
    sdk.on('metrics', (buf, ts) => {
      const frame = normalizeMetrics(decodeMetrics(buf));
      frame.sdkTimestampUs = ts;
      broadcast('frame', frame);
    });
    sdk.on('validationStatus', (code, ts, hint) => broadcast('hint', { code, hint }));
    sdk.on('processingStatus', (st) => broadcast('sdkStatus', { status: st }));
    sdk.on('error', (code, message, retryable) => broadcast('sdkError', { code, message, retryable }));
    if (kind === 'camera') sdk.useCamera(CameraSelection.default);
    else sdk.useFile(clipPath, { interframeDelayMs: Math.round(1000 / 24) });
    try {
      sdk.start();
      break;
    } catch (e) {
      await sdk.destroy();
      sdk = null;
      if (requestedMetrics === full) throw e;
      console.warn('lean metric set rejected, retrying with full bundles:', e.message);
    }
  }
  session = { kind, stop: async () => { await sdk.stopAsync(); await sdk.destroy(); } };
  broadcast('status', { state: 'running', source: kind, clip: kind === 'file' ? path.basename(clipPath) : null });
}

function listClips() {
  const dir = path.join(ROOT, 'media');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.mp4'));
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 10_000) throw new Error('body too large'); }
  return body ? JSON.parse(body) : {};
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  try {
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ clips: listClips(), hasKey: !!process.env.SMARTSPECTRA_API_KEY })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/start' && req.method === 'POST') {
      const body = await readJson(req);
      await stopSession({ silent: true });
      if (body.source === 'sim') startSim();
      else {
        if (body.consent !== true) { res.writeHead(403).end('camera/video use needs explicit consent'); return; }
        if (body.source === 'camera') await startSdk('camera');
        else if (body.source === 'file') {
          const clip = path.basename(String(body.clip || ''));
          if (!listClips().includes(clip)) { res.writeHead(400).end('unknown clip'); return; }
          await startSdk('file', path.join(ROOT, 'media', clip));
        } else { res.writeHead(400).end('unknown source'); return; }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (url.pathname === '/stop' && req.method === 'POST') {
      await stopSession();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    const file = path.join(ROOT, 'public', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
    if (!file.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(file)) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    broadcast('sdkError', { message: e.message });
    res.writeHead(500).end(e.message);
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`Exhale Archer on http://${HOST}:${PORT}`));
  process.on('SIGINT', async () => { await stopSession(); process.exit(0); });
}
