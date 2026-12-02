# Attune

**Gesture input that calibrates itself to your hand.**

Webcam hand-gesture apps decide "is this a pinch?" by comparing a ratio against a fixed cut-off, and those cut-offs are usually tuned on the developer's own hands. Attune measures how *one person* pinches, makes a fist, holds still and reaches, in about 20 seconds. It then fits gesture thresholds, smoothing, cursor gain and target size to that person. It also includes the harness to test whether that actually beats fixed settings.

**Live demo: [attune-eight-amber.vercel.app](https://attune-eight-amber.vercel.app)** (Chrome on desktop, with a webcam).

![Attune landing page](docs/images/landing.png)

> **Status: built, not yet validated.** The calibration, adaptation, record/replay and benchmark code are all in place and pass desk checks on recorded and synthetic data. The evaluation still needs a corpus of at least eight people, which hasn't been recorded yet, so **there are no results yet**. They will be published whatever they show. See [ROADMAP.md](ROADMAP.md).

## Why

All of the numbers below come from one developer and 8,392 frames of real use:

| Smoothed pinch ratio | Pinched p50 | Pinched p95 | Open p5 | Open p50 |
|---|---|---|---|---|
| Right hand | 0.157 | 0.285 | 0.314 | 0.451 |
| Left hand  | 0.266 | 0.381 | 0.372 | 0.749 |

Even one person's two hands disagree. On the left hand, the pinched and open distributions *overlap* (pinched p95 0.381 is above open p5 0.372), so no single cut-off separates them cleanly. The shipped thresholds took ten rounds of measurement to settle (engage 0.22, release 0.40), and they were tuned for this one person.

A second person tried the app and their pinch never registered. Attune is the fix: measure each person instead of guessing.

## How it works

![Calibration in four poses](docs/images/setup.png)

1. **Calibrate (about 20 s).**
   - The open hand is captured passively. Then the person holds a pinch, a fist, a still hand and a slow sweep of their comfortable area.
   - Each capture waits until the hand is actually in the pose, and samples the same median-filtered signal the detectors use.
   - Before saving, it checks that the poses separate. A capture that fails says why ("your thumb and index finger need to actually touch") and retries that step only.
   - Each gesture ends with a live try-it on the real input pipeline.
2. **Derive thresholds.**
   - One shared formula covers every threshold gesture. Engage sits below the open hand's tail, and release clears the pinched hand's tail.
   - It holds up when the two distributions overlap, which a simple midpoint does not.
   - Margins are checked against four recorded hands by `verifyFixture()`.
3. **Adapt.**
   - The hold-still capture sets the One Euro filter's cut-off (1.0 Hz down to 0.3 Hz) and the minimum target size.
   - The sweep sets cursor gain, so the comfortable area maps onto the whole screen.
   - If someone's pinch and open hand read alike, selection switches to dwell.
4. **Evaluate.**
   - Every participant is recorded doing a scripted 40-second task. Only hand landmarks are recorded, never video.
   - Each recording is replayed offline three ways: with the shipped defaults, with defaults pooled from everyone else, and with the person's own calibration.
   - Each comparison is leave-one-person-out, with paired bootstrap 95% intervals.
   - Two kill criteria, set before any data, decide whether calibration earned its place. "Pooled from everyone else" is there so that calibration isn't only compared against one person's defaults.

The app also includes a **Control surface** for a live study: ISO 9241-9 pointing (effective-width throughput), scroll and drag, run counterbalanced with adaptation on and off. The original 3D air-drawing app is kept as **Sketch** mode.

## Try it

Chrome on macOS, with a webcam.

```bash
npm install
npm run dev          # http://localhost:5173
```

- `/` is the landing page. It never asks for the camera.
- `/app.html` is the app. On the first visit, calibration starts automatically.
- `/app.html#sketch` is the original 3D drawing mode.
- `/app.html?diag` adds the researcher tools: record and replay, the benchmark, and desk checks (`attuneCalib.verify()`, `attuneAdapt.verify()` in the console).

`npm run build` type-checks the code and builds both pages into `dist/`. It's a static site with no server code, so any static host works. For a subpath, build with `npx vite build --base=/attune/`.

## Use the core in your own app

`src/core.ts` is the part another webcam hand-input app would take. It has no runtime dependencies and never imports MediaPipe, so you keep your own tracker and pass in its 21 landmarks:

```ts
import { HandInputSource, CalibrationSession, applyProfile } from "./core";

applyProfile();                        // saved thresholds, or the shipped defaults
const hand = new HandInputSource();
const setup = new CalibrationSession();
setup.start();

function frame(now: number) {
  const landmarks = tracker.detect(video, now);
  const input = hand.update(landmarks, now); // { tip, pinching, drawing, erasing, present }
  setup.update(landmarks, input, now, tracker.fresh);
  requestAnimationFrame(frame);
}
```

It isn't published to npm yet. Whether to publish is an open decision (see the roadmap).

## Architecture

```
index.html, src/landing/   landing page: WebGL2 hero gradient, live-HTML product UI, Lenis scroll
app.html, src/main.ts      the app: one animation loop, the only place tracking meets UI
src/core.ts                public API of the reusable core
src/tracking/              the only layer that touches MediaPipe (handTracker.ts alone imports it)
  calibration/             capture session, derivation + validation, storage, still/sweep motion
  gestures.ts              pinch/fist ratios, median filter, hysteresis + debounce
  replay.ts, benchmark.ts  record/replay through the tracker interface; scoring and bootstrap CIs
src/adapt/                 calibration -> adaptation profile; ISO 9241-9 throughput
src/ui/                    Control surface and its tasks, calibration panel, researcher tools
src/scene/                 Sketch mode (Three.js); never sees a landmark
```

The load-bearing rule: `tracking/` hands the rest of the app one small type,
`HandInput { tip, pinching, drawing, erasing, present }`. Nothing downstream sees landmarks. A boundary check keeps `src/core.ts` free of `ui/`, `scene/`, `three` and MediaPipe.

**Stack:** Vite and TypeScript, with no UI framework and no backend. There are six dependencies (`@mediapipe/tasks-vision`, `three`, `lenis`, plus `vite`, `typescript` and `@types/three`). The MediaPipe model and WASM are vendored in `public/`, so nothing is fetched from a CDN at runtime.

## How it's verified

There's no test suite, on purpose. Gesture systems fail in ways only a person in front of a camera sees. During the original build, seven real bugs passed both a clean build and a code review, and only a person watching the screen caught them. Verification instead comes from:

- **Desk checks against recorded data:**
  - `verifyFixture()` derives thresholds for four recorded hands and checks their ordering and separation.
  - Also run: `verifyMotion()`, `verifyAdapt()`, `verifyFitts()` (a hand-computed throughput) and `verifyBenchmark()` (bootstrap and scoring).
- **Replay equivalence:** `verifyReplay()` replays a recording offline and requires that every frame's `HandInput` matches what the live pipeline produced.
- **Manual passes in Chrome** for anything behavioural. These are tracked in the roadmap.
- **CI:** type check and production build on every push and pull request.

## Privacy

- Everything runs in the browser, and video never leaves the computer.
- Calibration stores summary statistics in `localStorage`.
- Research recordings hold hand landmark positions only. Each one asks for consent and is downloaded as a local file.
- The landing page never asks for camera access.

## Scope, stated plainly

Attune is a research prototype and a calibration module. It is not assistive technology, and it makes no medical claims. It measures how a hand moves to tune input, and never why. Prior art it builds on includes ability-based design and SUPPLE (Gajos et al., 2008), the One Euro filter (Casiez et al., 2012), and ISO 9241-9 / Soukoreff & MacKenzie (2004) for throughput.

## License

[MIT](LICENSE).
