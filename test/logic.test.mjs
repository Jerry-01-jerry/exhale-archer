import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normalizeMetrics, blinkEdges } from '../lib/signals.mjs';
import { BreathSway, aimOffset, isSteady, scoreShot, Round, coachTip, roundSummary, explainSdkError } from '../public/archer.js';
import { Simulator, simulatedBreath } from '../lib/sim.mjs';

const require = createRequire(import.meta.url);

test('normalizeMetrics decodes a real SmartSpectra protobuf buffer', () => {
  // Build a buffer with the SDK's own generated protobuf classes, then decode it the same way server.mjs does.
  const { Metrics, decodeMetrics } = require('@smartspectra/node-sdk/messages');
  const msg = Metrics.create({
    breathing: {
      upperTrace: [{ value: 0.1, timestamp: 1_000_000 }, { value: 0.4, timestamp: 1_033_333 }],
      rate: [{ value: 13.5, confidence: 0.9, stable: true, timestamp: 1_033_333 }],
    },
    cardio: { pulseRate: [{ value: 71, confidence: 0.8, timestamp: 1_033_333 }] },
    face: { blinking: [{ detected: false, timestamp: 1_000_000 }, { detected: true, timestamp: 1_033_333 }] },
  });
  const buf = Metrics.encode(msg).finish();
  const f = normalizeMetrics(decodeMetrics(buf));
  assert.equal(f.breathTrace.length, 2);
  assert.equal(f.breathTrace[1].t, 1_033_333);
  assert.ok(Math.abs(f.breathTrace[1].v - 0.4) < 1e-6);
  assert.equal(f.breathingRate, 13.5);
  assert.equal(f.pulseRate, 71);
  assert.deepEqual(f.blinks.map((b) => b.detected), [false, true]);
});

test('normalizeMetrics tolerates empty / partial input', () => {
  assert.deepEqual(normalizeMetrics(null).breathTrace, []);
  const f = normalizeMetrics({ breathing: { upperTrace: [{ value: 1 }] } });
  assert.equal(f.breathTrace.length, 0);
  assert.equal(f.pulseRate, null);
});

test('blinkEdges finds rising edges and debounces', () => {
  const st = { prev: false, lastEdge: -Infinity };
  const s = [
    { t: 0, detected: false }, { t: 100_000, detected: true }, { t: 200_000, detected: false },
    { t: 300_000, detected: true },  // too soon (200 ms after previous edge)
    { t: 400_000, detected: false }, { t: 900_000, detected: true },
  ];
  assert.deepEqual(blinkEdges(s, st), [100_000, 900_000]);
});

test('breath sway is steady in the natural pause and moving mid-breath', () => {
  const sway = new BreathSway();
  const samples = [];
  for (let i = 0; i < 30 * 20; i++) samples.push({ t: i * 33_333, v: simulatedBreath(i / 30, 12) });
  sway.push(samples);
  // cycle = 5 s: inhale 0-2 s, exhale 2-3.75 s, pause 3.75-5 s
  const at = (sec) => sway.velocityAt(10e6 + sec * 1e6);
  assert.ok(isSteady(at(4.4)), 'pause should be steady');
  assert.ok(at(1.0) > 0.5, 'mid-inhale should move up');
  assert.ok(at(2.9) < -0.5, 'mid-exhale should move down');
});

test('aimOffset is centred when still and tremors with pulse', () => {
  const still = aimOffset({ velocity: 0, pulseRate: null, tSec: 1.234, radius: 200 });
  assert.equal(still.x, 0); assert.equal(still.y, 0);
  const pulse = aimOffset({ velocity: 0, pulseRate: 60, tSec: 0.25, radius: 200 });
  assert.ok(Math.abs(pulse.y) > 4 && Math.abs(pulse.y) < 6);
  const moving = aimOffset({ velocity: 1, pulseRate: null, tSec: 0, radius: 200 });
  assert.ok(moving.y < -100);
});

test('scoring and rounds', () => {
  assert.equal(scoreShot(0, 0, 200), 10);
  assert.equal(scoreShot(199, 0, 200), 1);
  assert.equal(scoreShot(250, 0, 200), 0);
  const r = new Round(2);
  r.shoot(0, 0, 200, true); r.shoot(150, 0, 200, false);
  assert.equal(r.done, true); assert.equal(r.total, 13); assert.equal(r.pauseShots, 1);
  assert.equal(r.shoot(0, 0, 200, true), null);
});

test('coach tips never make medical claims', () => {
  for (const br of [null, 5, 12, 25]) {
    const tip = coachTip(br);
    assert.doesNotMatch(tip, /health|medical|diagnos|anxiety|stress|heart disease/i);
  }
});

test('simulator produces labelled frames with blinks', () => {
  const sim = new Simulator({ stepMs: 1000 });
  let blinks = 0;
  for (let i = 0; i < 10; i++) {
    const f = sim.step();
    assert.equal(f.simulated, true);
    assert.ok(f.breathTrace.length >= 29);
    blinks += blinkEdges(f.blinks, sim._st || (sim._st = { prev: false, lastEdge: -Infinity })).length;
  }
  assert.ok(blinks >= 2);
});

test('round summary separates still-shots from moving shots', () => {
  const r = new Round(4);
  r.shoot(0, 0, 100, true);      // 10, still
  r.shoot(25, 0, 100, true);     // 8, still
  r.shoot(60, 0, 100, false);    // 4, moving
  r.shoot(150, 0, 100, false);   // miss
  const s = roundSummary(r);
  assert.equal(s.total, 22);
  assert.equal(s.best, 10);
  assert.equal(s.stillShots, 2);
  assert.equal(s.misses, 1);
  assert.equal(s.avgStill, 9);
  assert.equal(s.avgMoving, 2);
  assert.equal(roundSummary(new Round(10)).avgStill, null);
});

test('SDK error codes get plain-language explanations', () => {
  assert.match(explainSdkError(2), /rejected/);
  assert.match(explainSdkError(4), /credits/);
  assert.match(explainSdkError(5), /network/);
  assert.equal(explainSdkError(99, 'raw'), 'raw');
});
