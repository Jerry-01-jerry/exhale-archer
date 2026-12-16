import { BreathSway, aimOffset, isSteady, Round, coachTip, blinkEdges, roundSummary, explainSdkError } from './archer.js';

const $ = (id) => document.getElementById(id);
const canvas = $('c'), ctx = canvas.getContext('2d');
const traceCanvas = $('trace'), tctx = traceCanvas.getContext('2d');
const RADIUS = 220, CX = canvas.width / 2, CY = canvas.height / 2;

let sway = new BreathSway();
let round = new Round(10);
let blinkState = { prev: false, lastEdge: -Infinity };
let anchor = null;            // { sdkT, wall } maps SDK time to wall-clock for smooth playback
let pulseRate = null, breathingRate = null;
let lastShot = null, flash = 0;
let running = false;
let curSource = null, clipName = null;
let packets = 0, firstPacketAt = null, lastPacketAt = null, startedAt = null, blinkFlash = 0, steadyMs = 0, lastFrameT = null;
let sdkRan = false, clipEnded = false, summaryShown = false;
const SOURCE_LABEL = { camera: 'LIVE CAMERA', file: 'RECORDED CLIP', sim: 'SIMULATED - not real signals' };
const DELAY_US = 700_000;     // play the trace slightly behind real time so we can interpolate

// ---------- consent + start ----------
const agree = $('agree');
let hasKey = false;
agree.addEventListener('change', updateButtons);
function updateButtons() {
  $('btnCamera').disabled = !(agree.checked && hasKey);
  $('btnFile').disabled = !(agree.checked && hasKey && $('clip').options.length);
}

const es = new EventSource('/events');
es.addEventListener('hello', (e) => {
  const d = JSON.parse(e.data);
  hasKey = d.hasKey;
  $('clip').innerHTML = d.clips.map((c) => `<option>${c}</option>`).join('') || '<option disabled>no clips in media/</option>';
  $('keyNote').textContent = hasKey ? '' : 'No SmartSpectra API key found (.env), so only the simulated mode is available.';
  updateButtons();
});
es.addEventListener('frame', (e) => onFrame(JSON.parse(e.data)));
es.addEventListener('hint', (e) => { const d = JSON.parse(e.data); $('hint').textContent = d.hint ? `Camera hint: ${d.hint}` : ''; });
es.addEventListener('sdkError', (e) => {
  const d = JSON.parse(e.data);
  const text = explainSdkError(d.code, d.message);
  $('hint').textContent = `SmartSpectra: ${text}`;
  if (!running) $('keyNote').textContent = text;
});
es.addEventListener('sdkStatus', (e) => {
  const st = JSON.parse(e.data).status;
  if (st === 3) sdkRan = true;                       // kRunning
  if (st === 1 && sdkRan && curSource === 'file') {     // kIdle after running = end of the clip
    clipEnded = true;
    $('hint').textContent = 'The recorded clip has ended. Finish with Space, or press Play again.';
  }
});
es.addEventListener('status', (e) => { const d = JSON.parse(e.data); if (d.state === 'stopped') showConsent(); });

async function start(source) {
  const body = { source, consent: source === 'sim' ? undefined : agree.checked, clip: $('clip').value };
  const r = await fetch('/start', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) { $('keyNote').textContent = await r.text(); return; }
  sway = new BreathSway(); round = new Round(10); blinkState = { prev: false, lastEdge: -Infinity };
  anchor = null; lastShot = null; pulseRate = breathingRate = null; running = true;
  curSource = body.source; clipName = curSource === 'file' ? body.clip : null;
  packets = 0; firstPacketAt = lastPacketAt = null; startedAt = performance.now(); steadyMs = 0; lastFrameT = null;
  sdkRan = clipEnded = summaryShown = false;
  $('summary').classList.add('hidden'); $('hint').textContent = '';
  const badge = $('srcBadge');
  badge.className = 'badge ' + { camera: 'live', file: 'rec', sim: 'sim' }[source];
  badge.textContent = SOURCE_LABEL[source];
  $('clipNote').textContent = source === 'file'
    ? `SmartSpectra is measuring the recorded clip ${body.clip} in real time (MCD-rPPG dataset, CC BY 4.0). No webcam is used.`
    : source === 'sim' ? 'Synthetic breathing, pulse and blinks so you can try the game without a camera or key. Not SDK output.'
    : 'SmartSpectra is measuring your camera in real time. The image is never shown or saved.';
  $('consent').classList.add('hidden'); $('howto').classList.add('hidden'); $('game').classList.remove('hidden');
}
$('btnCamera').onclick = () => start('camera');
$('btnFile').onclick = () => start('file');
$('btnSim').onclick = () => start('sim');
$('btnStop').onclick = () => fetch('/stop', { method: 'POST' });
$('btnAgain').onclick = () => start(curSource);
$('btnBack').onclick = () => fetch('/stop', { method: 'POST' });
window.addEventListener('beforeunload', () => navigator.sendBeacon('/stop'));
function showConsent() { running = false; $('game').classList.add('hidden'); $('consent').classList.remove('hidden'); $('howto').classList.remove('hidden'); }

// ---------- signals ----------
function onFrame(f) {
  if (!running) return;
  packets++; lastPacketAt = performance.now(); if (firstPacketAt == null) firstPacketAt = lastPacketAt;
  sway.push(f.breathTrace);
  if (f.pulseRate) pulseRate = f.pulseRate;
  if (f.breathingRate) breathingRate = f.breathingRate;
  const latest = sway.latestT;
  if (latest != null && (!anchor || Math.abs(playhead() - (latest - DELAY_US)) > 1_500_000)) {
    anchor = { sdkT: latest - DELAY_US, wall: performance.now() };
  }
  for (const _ of blinkEdges(f.blinks || [], blinkState)) { blinkFlash = 1; release(); }
}
function playhead() {
  if (!anchor) return null;
  const t = anchor.sdkT + (performance.now() - anchor.wall) * 1000;
  return Math.min(t, sway.latestT ?? t);
}

// ---------- game ----------
let current = { x: 0, y: 0, steady: false };
function release() {
  if (!running || round.done || playhead() == null) return;
  lastShot = round.shoot(current.x, current.y, RADIUS, current.steady);
  flash = 1;
}
window.addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); release(); } });

function drawTarget() {
  const colors = ['#f4f4f4', '#f4f4f4', '#222', '#222', '#2f7fd8', '#2f7fd8', '#d84040', '#d84040', '#f2c230', '#f2c230'];
  for (let i = 0; i < 10; i++) {
    ctx.beginPath(); ctx.arc(CX, CY, RADIUS * (1 - i / 10), 0, Math.PI * 2);
    ctx.fillStyle = colors[i]; ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
  }
}

function frame() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawTarget();
  for (const s of round.shots) {
    ctx.beginPath(); ctx.arc(CX + s.dx, CY + s.dy, 6, 0, Math.PI * 2);
    ctx.fillStyle = s.steady ? '#5ccf8a' : '#111'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  const t = playhead();
  if (t != null) {
    const v = sway.velocityAt(t);
    const off = aimOffset({ velocity: v, pulseRate, tSec: performance.now() / 1000, radius: RADIUS });
    current = { x: off.x, y: off.y, steady: isSteady(v) };
    const now = performance.now();
    steadyMs = current.steady ? steadyMs + (lastFrameT ? now - lastFrameT : 0) : 0;
    lastFrameT = now;
    if (current.steady) {   // soft green halo that grows while you stay still
      const g = Math.min(1, steadyMs / 1200);
      ctx.beginPath(); ctx.arc(CX + off.x, CY + off.y, 22 + 18 * g, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(92,207,138,${0.18 + 0.22 * g})`; ctx.fill();
    }
    ctx.strokeStyle = current.steady ? '#5ccf8a' : '#ffffff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(CX + off.x, CY + off.y, 16, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(CX + off.x - 26, CY + off.y); ctx.lineTo(CX + off.x + 26, CY + off.y);
    ctx.moveTo(CX + off.x, CY + off.y - 26); ctx.lineTo(CX + off.x, CY + off.y + 26); ctx.stroke(); ctx.lineWidth = 1;
    $('steady').textContent = current.steady ? 'STEADY - release now' : (v > 0 ? 'rising (breathing in)' : 'falling (breathing out)');
    $('steady').style.color = current.steady ? 'var(--ok)' : 'var(--text)';
  } else {
    ctx.fillStyle = '#fff'; ctx.font = '20px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('Waiting for the first breathing signal...', CX, 40);
  }
  if (flash > 0 && lastShot) {
    ctx.fillStyle = `rgba(255,255,255,${flash})`; ctx.font = 'bold 44px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(lastShot.score === 0 ? 'MISS' : `${lastShot.score}${lastShot.steady ? '  still-shot' : ''}`, CX, 60);
    flash = Math.max(0, flash - 0.012);
  }
  drawOverlay();
  if (round.done && !summaryShown) showSummary();
  $('br').textContent = breathingRate ? breathingRate.toFixed(0) : '--';
  $('pr').textContent = pulseRate ? pulseRate.toFixed(0) : '--';
  $('score').textContent = round.total;
  $('arrows').textContent = `${round.shots.length} / ${round.arrows} arrows, ${round.pauseShots} released in the still moment`;
  $('tip').textContent = coachTip(breathingRate);
  drawTrace(t);
  requestAnimationFrame(frame);
}

function drawOverlay() {
  if (!curSource) return;
  // Source label burned into the canvas so screenshots and videos always say where the signal came from.
  const label = curSource === 'file' ? `RECORDED CLIP - ${clipName || ''}` : SOURCE_LABEL[curSource];
  ctx.font = 'bold 14px system-ui'; ctx.textAlign = 'left';
  const w = ctx.measureText(label).width + 20;
  ctx.fillStyle = { camera: 'rgba(120,20,20,.85)', file: 'rgba(90,64,10,.85)', sim: 'rgba(25,45,70,.85)' }[curSource];
  ctx.fillRect(10, 10, w, 26);
  ctx.fillStyle = { camera: '#ff9d9d', file: '#f2b84b', sim: '#9cc6ff' }[curSource];
  ctx.fillText(label, 20, 28);
  ctx.font = '12px system-ui'; ctx.fillStyle = 'rgba(232,238,245,.75)';
  ctx.fillText(curSource === 'sim' ? 'Synthetic signals (no SDK)' : 'Signals: Presage SmartSpectra SDK - breathing trace, pulse, blinks',
    10, canvas.height - 12);
  if (blinkFlash > 0) {
    ctx.textAlign = 'right'; ctx.font = 'bold 16px system-ui';
    ctx.fillStyle = `rgba(242,184,75,${blinkFlash})`;
    ctx.fillText(curSource === 'sim' ? 'BLINK (simulated)' : 'BLINK detected', canvas.width - 14, 28);
    blinkFlash = Math.max(0, blinkFlash - 0.02);
  }
  // Signal liveness: how many SDK packets arrived and how fresh the last one is.
  const age = lastPacketAt == null ? null : (performance.now() - lastPacketAt) / 1000;
  const elapsed = startedAt == null ? 0 : (performance.now() - startedAt) / 1000;
  $('live').textContent = lastPacketAt == null
    ? `waiting for the first packet (${elapsed.toFixed(0)} s)`
    : `${packets} packets, ${(packets / Math.max(1, (lastPacketAt - firstPacketAt) / 1000)).toFixed(1)}/s, last ${age.toFixed(1)} s ago`;
  $('liveLabel').textContent = curSource === 'sim' ? 'Simulated feed' : 'SDK signal';
  $('live').style.color = age != null && age > 3 ? 'var(--bad)' : 'var(--muted)';
}

function showSummary() {
  summaryShown = true;
  const s = roundSummary(round);
  const fmt = (x) => (x == null ? '-' : x.toFixed(1));
  $('sumTotal').textContent = `${s.total} / ${round.arrows * 10}`;
  $('sumRank').textContent = s.rank;
  $('sumRows').innerHTML = [
    ['Still-shots (released while steady)', `${s.stillShots} / ${s.arrows}`],
    ['Average score, still-shots', fmt(s.avgStill)],
    ['Average score, moving shots', fmt(s.avgMoving)],
    ['Best arrow', s.best ?? '-'],
    ['Misses', s.misses],
    ['Signal source', curSource === 'file' ? `Recorded clip (${clipName})` : SOURCE_LABEL[curSource]],
  ].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  $('sumNote').textContent = s.avgStill != null && s.avgMoving != null
    ? (s.avgStill > s.avgMoving ? 'Your still-shots scored higher than your moving shots - that is the respiratory pause at work.'
      : 'This round your moving shots scored as well as your still-shots. Try waiting for the green halo.')
    : 'Release on the green halo after an exhale to earn still-shots.';
  $('summary').classList.remove('hidden');
}

function drawTrace(t) {
  tctx.clearRect(0, 0, traceCanvas.width, traceCanvas.height);
  if (t == null || sway.samples.length < 2) return;
  let lo = Infinity, hi = -Infinity;
  for (const s of sway.samples) { lo = Math.min(lo, s.v); hi = Math.max(hi, s.v); }
  const span = 15e6, W = traceCanvas.width, H = traceCanvas.height;
  tctx.strokeStyle = '#f2b84b'; tctx.beginPath();
  let first = true;
  for (const s of sway.samples) {
    if (s.t < t - span || s.t > t) continue;
    const x = W - ((t - s.t) / span) * W, y = H - 6 - ((s.v - lo) / (hi - lo || 1)) * (H - 12);
    if (first) { tctx.moveTo(x, y); first = false; } else tctx.lineTo(x, y);
  }
  tctx.stroke();
}
requestAnimationFrame(frame);

// Read-only hook for the demo-recording script (no game control).
window.__archer = { get shots() { return round.shots.length; }, get done() { return round.done; }, get packets() { return packets; }, get source() { return curSource; } };
