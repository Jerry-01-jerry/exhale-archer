# Exhale Archer

Aim with your breathing, steady with your stillness, release with a blink.

Archers and biathletes are taught to shoot in the **natural respiratory pause**, the quiet moment after you breathe
out when your chest stops moving. Exhale Archer turns that into a small browser game driven by the
**Presage SmartSpectra SDK**:

| Live signal (SmartSpectra) | What it does in the game |
| --- | --- |
| Breathing trace (`CHEST_BREATHING`) | Its speed pushes the crosshair: up while you breathe in, down while you breathe out, centred and green (**STEADY**) in the pause |
| Pulse rate (`PULSE_RATE`) | A small tremor in the crosshair at your own pulse frequency |
| Blinking (`BLINKING`) | A blink releases the arrow (hands-free); Space works too |
| Breathing rate (`BREATHING_RATE`) | A gentle game tip ("longer exhale, longer steady window") |

Ten arrows per round. Arrows released in the still moment are marked green and counted as "still-shots".

Before the first arrow there is a short warm-up: the range stays closed until the SDK's own readiness check says the picture is good (face and chest in view) and there are 8 seconds of breathing trace. Pulse is optional: the game waits up to 20 s for it, then plays on breathing and blinks only. Readings show "--" until the SDK actually has them. Sounds are generated in code (M mutes), and Play again keeps the same SDK session.

## Run it

Needs Node.js 20+ (24 recommended) on macOS Apple Silicon, Windows x64 or Linux x64/arm64 (glibc 2.35+), and a free
SmartSpectra API key from <https://physiology.presagetech.com/auth/register>.

```bash
npm install                      # pulls @smartspectra/node-sdk 3.5.0 (native runtimes, a few hundred MB)
cp .env.example .env             # put your key in SMARTSPECTRA_API_KEY (.env is gitignored)
npm start                        # open http://127.0.0.1:8090
```

Three modes on the start screen:

- **Live camera**: `sdk.useCamera(CameraSelection.default)`, the real thing.
- **Recorded clip**: `sdk.useFile(clip, { interframeDelayMs: 42 })` plays a face video through the same SDK pipeline
  in real time. Get a sample with `npm run setup:clip` (needs `ffmpeg`): one clip from the
  [MCD-rPPG dataset](https://huggingface.co/datasets/kyegorov/mcd_rppg), CC BY 4.0, Egorov et al., *Gaze into the
  Heart: A Multi-View Video Dataset for rPPG and Health Biomarkers Estimation*, ACM MM 2025.
- **Simulated**: synthetic signals, no camera and no key. Clearly labelled "SIMULATED - not real signals" in the game.

The signal source is burned into the game canvas (LIVE CAMERA / RECORDED CLIP - file name / SIMULATED), so every
screenshot and video says where the numbers came from. The side panel shows SDK liveness (packets received, packets per
second, age of the last packet) and plain-language SDK errors (rejected key, out of credits, network). After ten arrows
an end-of-round card compares the average score of still-shots with moving shots.

## How it is built

- `server.mjs`: a small local Node server (bound to `127.0.0.1`). It owns one `SmartSpectraSDK` with
  `requestedMetrics: [...breathingMetrics, PULSE_RATE, BLINKING]` (falls back to the full breathing/cardio/face
  bundles if the lean set is rejected) and `enableTelemetry: false`. Each `metrics` event is decoded with
  `decodeMetrics()`, reduced to a small frame by `lib/signals.mjs`, and pushed to the page with Server-Sent Events.
  `validationStatus` hints ("move closer", etc.) and SDK errors are shown in the game.
- `public/archer.js`: the game logic (breath velocity, steady detection, pulse tremor, scoring, blink edges), shared
  by the page and the tests.
- `public/game.js`: canvas rendering, consent screen, playback of the trace about 0.7 s behind real time so it can be
  interpolated smoothly.

## Consent and data handling

- Nothing starts until you tick the consent box; the server also refuses camera/clip sessions without it.
- The camera is open only while a round runs; Stop (or closing the tab) ends the session.
- Frames are processed in memory by the SDK on your machine and discarded. The app records, stores and uploads
  nothing; no accounts, no analytics, no AI services.
- The SDK contacts Presage's service to validate the API key, meter usage and fetch its models. SDK telemetry is turned off (`enableTelemetry: false`).
- The key lives only in your local `.env`.
- The numbers are game inputs, not health measurements, and no medical claims are made.

## Tests

```bash
npm test
```

14 tests: decoding a real SmartSpectra protobuf buffer (built with the SDK's own `Metrics` class), steady/moving
detection on a breathing waveform, pulse tremor, blink debouncing, scoring, the end-of-round summary, SDK error messages, consent enforcement, path traversal, and
the SSE stream in simulated mode. They need no camera and no key and spend no credits.

## Recording a demo video (headless Linux)

```bash
node scripts/record-demo.mjs --mode sim                                  # no key, no SDK: dry run
node scripts/record-demo.mjs --mode file --clip 1020_IriunWebcam_before.mp4
```

Xvfb + Chromium (Playwright) + ffmpeg: consent screen (box ticked on camera) -> one round -> end card. Writes
`demo-out/exhale-archer-<mode>-<timestamp>.mp4` (H.264, yuv420p, faststart, a new name each run). Needs `Xvfb`,
`ffmpeg` and a `playwright-core` + Chromium install (`PLAYWRIGHT_CORE=`, `CHROME=` to point at them).
Note: the SDK ships its own TLS root certificates and ignores `SSL_CERT_FILE`, so behind a TLS-intercepting proxy its
key check fails with a network error (seen on our cloud VM). Run it on a machine with a normal connection.

## Licence

App code: MIT. The SmartSpectra SDK is Presage's own licence (see `node_modules/@smartspectra/node-sdk/LICENSE`).
Sample clip: CC BY 4.0 (credit above). Built for the DEV Presage SmartSpectra SDK Challenge: Round Two (December 2026).
