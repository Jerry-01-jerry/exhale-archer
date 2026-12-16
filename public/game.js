import { BreathSway, aimOffset, isSteady, Round, coachTip, blinkEdges, roundSummary, explainSdkError, readiness, WARMUP } from './archer.js';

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
// Warm-up gate state (see readiness() in archer.js)
let ready = false, okSince = null, sawValidation = false, traceReadyAt = null, gateInfo = null, readyNote = '', readyFlash = 0;

// ---------- sound (Web Audio, generated in code; M toggles mute) ----------
let actx = null, muted = false;
function audio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { actx = null; } }
  if (actx && actx.state === 'suspended') actx.resume();
  return actx;
}
function tone(freq, dur, { type = 'sine', gain = 0.15, slideTo = null, delay = 0 } = {}) {
  const a = audio(); if (!a || muted) return;
  const t0 = a.currentTime + delay, o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
  g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(a.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
function sfx(kind, shot) {
  if (kind === 'ready') { tone(660, 0.18); tone(990, 0.3, { delay: 0.16 }); }
  if (kind === 'release') tone(240, 0.16, { type: 'triangle', slideTo: 90, gain: 0.12 });
  if (kind === 'hit') {
    if (!shot || shot.score === 0) { tone(110, 0.2, { type: 'square', gain: 0.05, delay: 0.12 }); return; }
    tone(150, 0.12, { gain: 0.25, delay: 0.12 });
    if (shot.steady) { tone(880, 0.35, { gain: 0.08, delay: 0.16 }); tone(1320, 0.45, { gain: 0.06, delay: 0.22 }); }
  }
}
window.addEventListener('keydown', (e) => { if (e.code === 'KeyM') muted = !muted; });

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
es.addEventListener('hint', (e) => {
  const d = JSON.parse(e.data);
  $('hint').textContent = d.hint ? `Camera hint: ${d.hint}` : '';
  sawValidation = true;
  if (d.code === 0) { if (okSince == null) okSince = performance.now(); } else okSince = null;   // 0 = kOk
});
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
  ready = source === 'sim'; okSince = null; sawValidation = false; traceReadyAt = null; gateInfo = null; readyNote = ''; readyFlash = 0;
  audio();   // unlock Web Audio inside the click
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
// Play again keeps the SDK session running, so the warm-up and the pulse lock carry over to the next round.
function newRound() {
  round = new Round(10); lastShot = null; flash = 0; summaryShown = false;
  $('summary').classList.add('hidden');
}
$('btnAgain').onclick = () => (running && curSource && !clipEnded ? newRound() : start(curSource));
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
  if (!running || !ready || round.done || playhead() == null) return;
  lastShot = round.shoot(current.x, current.y, RADIUS, current.steady);
  flash = 1;
  sfx('release'); sfx('hit', lastShot);
}

function updateGate() {
  if (ready || !running || curSource === 'sim') return;
  const now = performance.now();
  const span = sway.samples.length > 1 ? sway.latestT - sway.samples[0].t : 0;
  const r = readiness({
    okForMs: okSince == null ? null : now - okSince,
    sawValidation,
    sinceFirstPacketMs: firstPacketAt == null ? 0 : now - firstPacketAt,
    traceSpanUs: span,
    pulseRate,
    sinceTraceReadyMs: traceReadyAt == null ? 0 : now - traceReadyAt,
  });
  if (r.steps[0].done && r.steps[1].done && traceReadyAt == null) traceReadyAt = now;
  gateInfo = r;
  if (r.ready) {
    ready = true; readyFlash = 1; sfx('ready');
    readyNote = r.capped && !(r.steps[0].done && r.steps[1].done) ? 'Starting anyway: the camera picture never fully settled.'
      : r.pulseTimedOut ? 'Pulse did not lock this time - playing on breathing and blinks (no tremor).' : '';
  }
}

function drawGate() {
  if (ready || !gateInfo) {
    if (!ready && curSource !== 'sim') {
      ctx.fillStyle = 'rgba(10,16,24,.82)'; ctx.fillRect(CX - 210, CY - 60, 420, 120);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 20px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('Getting ready...', CX, CY - 20);
      ctx.font = '14px system-ui'; ctx.fillStyle = 'rgba(232,238,245,.8)';
      ctx.fillText('Sit back so the camera sees your face and chest.', CX, CY + 10);
    }
    return;
  }
  const h = 46 + gateInfo.steps.length * 28 + 30;
  ctx.fillStyle = 'rgba(10,16,24,.88)'; ctx.fillRect(CX - 270, CY - h / 2, 540, h);
  ctx.textAlign = 'left'; ctx.fillStyle = '#fff'; ctx.font = 'bold 20px system-ui';
  ctx.fillText('Getting ready - no arrows yet', CX - 246, CY - h / 2 + 32);
  gateInfo.steps.forEach((s, i) => {
    const y = CY - h / 2 + 66 + i * 28;
    ctx.fillStyle = s.done ? '#5ccf8a' : 'rgba(232,238,245,.55)'; ctx.font = 'bold 18px system-ui';
    ctx.fillText(s.done ? '[x]' : '[ ]', CX - 246, y);
    ctx.font = '17px system-ui'; ctx.fillText(s.label, CX - 206, y);
  });
  ctx.font = '13px system-ui'; ctx.fillStyle = 'rgba(232,238,245,.7)';
  ctx.fillText('Sit back so face and chest are in view, light on your face, breathe normally.', CX - 246, CY + h / 2 - 14);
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
  updateGate();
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
    if (current.steady && ready) {   // soft green halo that grows while you stay still
      const g = Math.min(1, steadyMs / 1200);
      ctx.beginPath(); ctx.arc(CX + off.x, CY + off.y, 22 + 18 * g, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(92,207,138,${0.18 + 0.22 * g})`; ctx.fill();
    }
    ctx.strokeStyle = !ready ? 'rgba(255,255,255,.45)' : current.steady ? '#5ccf8a' : '#ffffff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(CX + off.x, CY + off.y, 16, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(CX + off.x - 26, CY + off.y); ctx.lineTo(CX + off.x + 26, CY + off.y);
    ctx.moveTo(CX + off.x, CY + off.y - 26); ctx.lineTo(CX + off.x, CY + off.y + 26); ctx.stroke(); ctx.lineWidth = 1;
    $('steady').textContent = !ready ? (v > 0.25 ? 'rising (warming up)' : v < -0.25 ? 'falling (warming up)' : 'still (warming up)')
      : current.steady ? 'STEADY - release now' : (v > 0 ? 'rising (breathing in)' : 'falling (breathing out)');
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
  drawGate();
  if (readyFlash > 0) {
    ctx.fillStyle = `rgba(92,207,138,${readyFlash})`; ctx.font = 'bold 30px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('Ready - first arrow!', CX, CY - RADIUS - 2 > 40 ? CY - RADIUS - 2 : 96);
    readyFlash = Math.max(0, readyFlash - 0.008);
  }
  drawOverlay();
  if (round.done && !summaryShown) showSummary();
  // Readings are shown only once the warm-up is done; before that the SDK's numbers are still settling.
  $('br').textContent = !ready ? (breathingRate ? '...' : '--') : breathingRate ? breathingRate.toFixed(0) : '--';
  $('pr').textContent = !ready ? (pulseRate ? '...' : '--') : pulseRate ? pulseRate.toFixed(0) : '--';
  $('score').textContent = round.total;
  $('arrows').textContent = `${round.shots.length} / ${round.arrows} arrows, ${round.pauseShots} released in the still moment`;
  $('tip').textContent = readyNote || (ready ? coachTip(breathingRate) : 'Warming up: the SmartSpectra readings need a few seconds of a good picture.');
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
