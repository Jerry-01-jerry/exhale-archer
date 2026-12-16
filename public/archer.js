// Exhale Archer game logic. Pure functions/classes, shared by the browser page and the Node tests.
// Idea from real archery & biathlon: you shoot in the "natural respiratory pause" after an exhale,
// when the chest is still. Here the crosshair is pushed by how fast your chest is moving
// (SmartSpectra breathing trace), trembles with your pulse rate, and you release by blinking.

export const RINGS = 10;

export class BreathSway {
  constructor({ windowUs = 20_000_000, smoothUs = 500_000 } = {}) {
    this.windowUs = windowUs;
    this.smoothUs = smoothUs;
    this.samples = []; // {t, v} sorted by t (microseconds)
  }

  push(samples) {
    for (const s of samples) {
      const lastS = this.samples[this.samples.length - 1];
      if (!lastS || s.t > lastS.t) this.samples.push({ t: s.t, v: s.v });
    }
    const latest = this.samples.length ? this.samples[this.samples.length - 1].t : 0;
    while (this.samples.length && this.samples[0].t < latest - this.windowUs) this.samples.shift();
  }

  get latestT() { return this.samples.length ? this.samples[this.samples.length - 1].t : null; }

  range() {
    if (this.samples.length < 2) return 0;
    let lo = Infinity, hi = -Infinity;
    for (const s of this.samples) { if (s.v < lo) lo = s.v; if (s.v > hi) hi = s.v; }
    return hi - lo;
  }

  valueAt(t) {
    const a = this.samples;
    if (!a.length) return null;
    if (t <= a[0].t) return a[0].v;
    if (t >= a[a.length - 1].t) return a[a.length - 1].v;
    let lo = 0, hi = a.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid].t <= t) lo = mid; else hi = mid; }
    const f = (t - a[lo].t) / (a[hi].t - a[lo].t || 1);
    return a[lo].v + f * (a[hi].v - a[lo].v);
  }

  /** Signed chest velocity at t, normalised so ~1 means "a normal mid-breath". */
  velocityAt(t) {
    const r = this.range();
    if (r <= 0 || this.samples.length < 3) return 0;
    const h = this.smoothUs / 2;
    const v1 = this.valueAt(t - h), v2 = this.valueAt(t + h);
    const perSec = (v2 - v1) / (this.smoothUs / 1e6);
    const ref = r / 1.5; // half a breath (one full sweep of the range) takes ~1.5 s at ~20 breaths/min
    return Math.max(-1.5, Math.min(1.5, perSec / ref));
  }
}

/** Crosshair offset (pixels) from chest velocity, pulse tremor and a slow wobble. */
export function aimOffset({ velocity, pulseRate, tSec, radius }) {
  const a = radius * 0.6;
  const wobble = Math.sin(2 * Math.PI * 0.31 * tSec);
  const tremorAmp = radius * 0.025;
  const pulseHz = pulseRate ? pulseRate / 60 : 0;
  const tremor = pulseHz ? tremorAmp * Math.sin(2 * Math.PI * pulseHz * tSec) : 0;
  return {
    x: a * 0.45 * Math.abs(velocity) * wobble + tremor * 0.6,
    y: -a * velocity + tremor,
  };
}

export const isSteady = (velocity, threshold = 0.25) => Math.abs(velocity) < threshold;

/** Score 10 (bullseye) .. 1 (outer ring), 0 = miss. */
export function scoreShot(dx, dy, radius) {
  const d = Math.hypot(dx, dy);
  if (d >= radius) return 0;
  return RINGS - Math.floor((d / radius) * RINGS);
}

export class Round {
  constructor(arrows = 10) {
    this.arrows = arrows;
    this.shots = []; // {score, steady, dx, dy}
  }
  get done() { return this.shots.length >= this.arrows; }
  get total() { return this.shots.reduce((s, x) => s + x.score, 0); }
  get pauseShots() { return this.shots.filter((s) => s.steady).length; }
  shoot(dx, dy, radius, steady) {
    if (this.done) return null;
    const shot = { score: scoreShot(dx, dy, radius), steady, dx, dy };
    this.shots.push(shot);
    return shot;
  }
}

/** End-of-round numbers for the summary card. Pure, so it is tested. */
export function roundSummary(round) {
  const shots = round.shots;
  const n = shots.length;
  const still = shots.filter((s) => s.steady);
  const moving = shots.filter((s) => !s.steady);
  const avg = (a) => (a.length ? a.reduce((t, s) => t + s.score, 0) / a.length : null);
  const best = n ? Math.max(...shots.map((s) => s.score)) : null;
  const total = round.total;
  let rank = 'Keep breathing';
  if (total >= 85) rank = 'Olympic calm';
  else if (total >= 70) rank = 'Biathlete';
  else if (total >= 50) rank = 'Steady hand';
  else if (total >= 30) rank = 'Apprentice';
  return {
    arrows: n, total, best, stillShots: still.length, misses: shots.filter((s) => s.score === 0).length,
    avgStill: avg(still), avgMoving: avg(moving), rank,
  };
}

/**
 * Warm-up gate before the first arrow. The SDK needs a few seconds of a good picture before the breathing
 * trace means anything, and its pulse rate takes longer to lock. We only open the range when:
 *   1. the SDK's own readiness check has said OK (validation code 0) for `okHoldMs`,
 *   2. we have `traceUs` of breathing trace,
 *   3. a pulse rate has arrived, or we waited `pulseWaitMs` for it (then the game runs without tremor).
 * `maxWaitMs` is a hard cap so a dim room never locks the player out. Pure, so it is tested.
 */
export const WARMUP = { okHoldMs: 2000, traceUs: 8_000_000, pulseWaitMs: 20_000, maxWaitMs: 60_000, noValidationMs: 10_000 };
export function readiness({ okForMs, sawValidation, sinceFirstPacketMs, traceSpanUs, pulseRate, sinceTraceReadyMs }, cfg = WARMUP) {
  const picture = okForMs != null ? okForMs >= cfg.okHoldMs : (!sawValidation && sinceFirstPacketMs >= cfg.noValidationMs);
  const trace = traceSpanUs >= cfg.traceUs;
  const pulse = !!pulseRate;
  const pulseTimedOut = !pulse && picture && trace && sinceTraceReadyMs >= cfg.pulseWaitMs;
  const capped = sinceFirstPacketMs >= cfg.maxWaitMs;
  const ready = (picture && trace && (pulse || pulseTimedOut)) || capped;
  return {
    ready, pulseTimedOut, capped,
    steps: [
      { label: 'Face and chest in view', done: picture },
      { label: 'Breathing trace (8 s)', done: trace },
      { label: pulse ? 'Pulse locked' : 'Pulse locking (optional)', done: pulse || pulseTimedOut },
    ],
  };
}

/** Gentle, non-medical game tip based on the current breathing rate. */
export function coachTip(breathingRate) {
  if (breathingRate == null) return 'Waiting for a breathing signal...';
  if (breathingRate > 20) return 'Game tip: try a slower, longer exhale - the steady window after it gets longer.';
  if (breathingRate < 8) return 'Nice and slow. Release on the still moment after you breathe out.';
  return 'Breathe out, wait for the crosshair to settle, then blink to release.';
}

/** Detect rising edges (open -> closed) in blink samples, ignoring edges closer than minGapUs. */
export function blinkEdges(samples, state = { prev: false, lastEdge: -Infinity }, minGapUs = 400_000) {
  const edges = [];
  for (const s of samples) {
    if (s.detected && !state.prev && s.t - state.lastEdge >= minGapUs) {
      edges.push(s.t);
      state.lastEdge = s.t;
    }
    state.prev = s.detected;
  }
  return edges;
}

/** Plain-language text for SmartSpectra error codes (SmartSpectraErrorCode in the SDK typings). */
export function explainSdkError(code, message) {
  const known = {
    2: 'The API key was rejected (authentication failed). Check SMARTSPECTRA_API_KEY in .env.',
    4: 'This Presage account is out of credits.',
    5: 'Could not reach the Presage service (network error). The SDK needs internet to check the key.',
    6: 'The Presage service returned an error. Try again in a minute.',
    7: 'No camera available (or it is in use by another app).',
    13: 'A requested metric is not enabled for this API key.',
    14: 'The frame rate stayed too low for a reliable reading, so the session ended.',
  };
  return known[code] || message || (code != null ? `SmartSpectra error ${code}` : 'Unknown SmartSpectra error');
}
