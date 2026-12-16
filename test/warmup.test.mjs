import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readiness, WARMUP } from '../public/archer.js';

const base = { okForMs: 5000, sawValidation: true, sinceFirstPacketMs: 15000, traceSpanUs: 9_000_000, pulseRate: 72, sinceTraceReadyMs: 1000 };

test('warm-up: ready when picture OK, trace long enough and pulse locked', () => {
  const r = readiness(base);
  assert.equal(r.ready, true);
  assert.equal(r.pulseTimedOut, false);
  assert.deepEqual(r.steps.map((s) => s.done), [true, true, true]);
});

test('warm-up: chest not in view (validation not OK) keeps the range closed', () => {
  const r = readiness({ ...base, okForMs: null });
  assert.equal(r.ready, false);
  assert.equal(r.steps[0].done, false);
});

test('warm-up: OK must be held for okHoldMs, and the trace must be 8 s', () => {
  assert.equal(readiness({ ...base, okForMs: WARMUP.okHoldMs - 1 }).ready, false);
  assert.equal(readiness({ ...base, traceSpanUs: 7_999_999 }).ready, false);
});

test('warm-up: waits for pulse, then gives up after pulseWaitMs and plays without tremor', () => {
  assert.equal(readiness({ ...base, pulseRate: null, sinceTraceReadyMs: 5000 }).ready, false);
  const r = readiness({ ...base, pulseRate: null, sinceTraceReadyMs: WARMUP.pulseWaitMs });
  assert.equal(r.ready, true);
  assert.equal(r.pulseTimedOut, true);
});

test('warm-up: no validation events at all falls back to a timer; hard cap never locks the player out', () => {
  assert.equal(readiness({ ...base, okForMs: null, sawValidation: false, sinceFirstPacketMs: WARMUP.noValidationMs }).steps[0].done, true);
  const capped = readiness({ ...base, okForMs: null, traceSpanUs: 0, pulseRate: null, sinceFirstPacketMs: WARMUP.maxWaitMs });
  assert.equal(capped.ready, true);
  assert.equal(capped.capped, true);
});
