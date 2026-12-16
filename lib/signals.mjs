// Turn decoded SmartSpectra Metrics messages into a small, plain signal frame for the game.
// Works with protobufjs message objects (Long timestamps) and plain objects alike.

const num = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber();
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const last = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null);

/**
 * @param {object} m decoded Metrics (breathing, cardio, face)
 * @returns {{breathTrace: {t:number,v:number}[], breathingRate: number|null, breathingRateConfidence: number|null,
 *            pulseRate: number|null, pulseConfidence: number|null, blinks: {t:number,detected:boolean}[],
 *            talking: boolean|null}}
 */
export function normalizeMetrics(m) {
  const out = {
    breathTrace: [], breathingRate: null, breathingRateConfidence: null,
    pulseRate: null, pulseConfidence: null, blinks: [], talking: null,
  };
  if (!m || typeof m !== 'object') return out;
  const b = m.breathing || {};
  for (const s of b.upperTrace || []) {
    const t = num(s.timestamp), v = num(s.value);
    if (t != null && v != null) out.breathTrace.push({ t, v });
  }
  const br = last(b.rate);
  if (br) { out.breathingRate = num(br.value); out.breathingRateConfidence = num(br.confidence); }
  const pr = last((m.cardio || {}).pulseRate);
  if (pr) { out.pulseRate = num(pr.value); out.pulseConfidence = num(pr.confidence); }
  const f = m.face || {};
  for (const s of f.blinking || []) {
    const t = num(s.timestamp);
    if (t != null) out.blinks.push({ t, detected: !!s.detected });
  }
  const tk = last(f.talking);
  if (tk) out.talking = !!tk.detected;
  return out;
}

export { blinkEdges } from '../public/archer.js';
