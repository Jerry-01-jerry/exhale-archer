// Clearly-labelled SIMULATED signal source: lets you try the game (and run tests) without a camera or API key.
// It produces the same normalised frames as lib/signals.mjs does for real SmartSpectra output.

export function simulatedBreath(tSec, bpm = 12) {
  // inhale 40%, exhale 35%, natural pause 25% of each cycle
  const period = 60 / bpm;
  const p = (tSec % period) / period;
  if (p < 0.4) return 0.5 - 0.5 * Math.cos(Math.PI * (p / 0.4));          // 0 -> 1
  if (p < 0.75) return 0.5 + 0.5 * Math.cos(Math.PI * ((p - 0.4) / 0.35)); // 1 -> 0
  return 0;                                                                  // pause
}

export class Simulator {
  constructor({ bpm = 12, pulse = 68, blinkEverySec = 4.3, stepMs = 250 } = {}) {
    Object.assign(this, { bpm, pulse, blinkEverySec, stepMs });
    this.tUs = 0;
    this.nextBlink = blinkEverySec;
  }

  /** Advance by one step and return a normalised frame. */
  step() {
    const frame = { simulated: true, breathTrace: [], breathingRate: this.bpm, breathingRateConfidence: 1,
      pulseRate: this.pulse, pulseConfidence: 1, blinks: [], talking: false };
    const n = Math.round(this.stepMs / (1000 / 30));
    for (let i = 0; i < n; i++) {
      this.tUs += 1e6 / 30;
      const s = this.tUs / 1e6;
      frame.breathTrace.push({ t: this.tUs, v: simulatedBreath(s, this.bpm) });
      const blinking = s >= this.nextBlink && s < this.nextBlink + 0.15;
      frame.blinks.push({ t: this.tUs, detected: blinking });
      if (s >= this.nextBlink + 0.15) this.nextBlink += this.blinkEverySec;
    }
    return frame;
  }
}
