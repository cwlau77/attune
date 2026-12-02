# Roadmap

The project is past the build stage and into the evidence stage. Most of what's left is recording real people and reporting what happened, not writing more code.

- **Human** items need a person, a webcam, or a decision that only the owner can make.
- **Build** items can be specced and implemented.
- **Done** items are built, with what's still unchecked noted.

## Must have: the MVP isn't finished without these

| # | Item | Type | Why it's a must |
|---|---|---|---|
| M1 | **Verify calibration live.** One full calibration in Chrome, including the three failure messages, plus a second person who has never seen it. | Human | Calibration is the product. So far it has only been checked on synthetic and recorded data, and gesture bugs here have repeatedly passed builds and reviews and been caught only by a person watching the screen. |
| M2 | **Reproduce the problem.** Record at least 8 people other than the developer with *Record calibration + task* (`/app.html?diag`). | Human | The whole premise rests on one observation: one other person's pinch didn't register. If the shipped defaults work for nearly everyone, calibration has nothing to fix (kill criterion K1). |
| M3 | **Run the benchmark on that corpus** and report the miss rate, false activations, flicker and engage time under the shipped, pooled and own thresholds, with N and 95% intervals. | Human (the runner is built) | This is the headline result. Report it whatever it shows (kill criterion K2). |
| M4 | **Write up the case study:** problem, method, both baselines, results with CIs and N, limitations and prior art. It must also cover the negative result if a kill criterion trips. | Build | Without it the project has no finished output, and the README's "no results yet" stays true. |
| M5 | **Deploy a public demo.** It's a static build, so Vercel, Netlify or GitHub Pages all work (`--base` for a subpath). Add the URL to the README and the repo description. | Human (one decision) + Build | Portfolio readers won't clone a repo to see it. |
| M6 | **Choose a license.** | Human | A public repo with no license is all rights reserved, so nobody can reuse the core. |
| M7 | **Record a 20–30 s screen capture of a real hand calibrating and pointing**, for the README and the landing page. | Human | The current images are rendered product UI. A real hand is the most convincing evidence the project can show. |
| M8 | **Run the Sketch-mode regression check** after the calibration changes: draw, erase, undo and orbit, unchanged. | Human | Sketch is frozen, and any behaviour change there is a kill criterion (K6). |

## Should have: worth doing once the musts are in

| # | Item | Type | Notes |
|---|---|---|---|
| S1 | **Live pointing study:** counterbalanced adaptive vs fixed, Borg CR10 effort rating, arm posture noted. | Human | The harness (*Run study*) is built. This supports M3; it doesn't replace it. |
| S2 | **Keyboard path for the Control tasks** (Tab to a target, Space to select, arrows to scroll or drag). | Build | Mouse already works (WCAG 2.5.4), but there's no keyboard path yet. |
| S3 | **In-motion calibration captures** (quick pinch taps instead of only static holds). | Build | Pinch is about 4× noisier in motion than when held. The corpus from M2 already contains the moving-pinch data needed to evaluate this, so it comes after M2. |
| S4 | **Auto-tune the One Euro filter** (`minCutoff` and `beta`) from the hold-still and sweep captures. | Build | Today's rules are linear hypotheses. Needs M2's still/sweep recordings to fit. |
| S5 | **Warn when calibrating with the non-dominant hand.** One calibration is applied to both hands, so the other hand can end up worse than the defaults. | Build | Accepted limitation today; the warning is cheap. |
| S6 | **A desk check for the calibration flow itself:** a synthetic hand driving `CalibrationSession` through every phase, with tracking glitches. | Build | Done once by hand during the 2026-12 fix; worth keeping as a `verify*` check like the others, without touching the person's saved profile. |
| S7 | **Load Three.js only in Sketch mode** (dynamic import). | Build | The app bundle is about 790 kB, mostly Three.js, which Control mode never renders. |
| S8 | **A results screen after calibration** showing what was set (in plain terms, never as clinical numbers), with *redo one step*. | Build | Right now the only place to see it is the sidebar profile card. |
| S9 | **Publish the core to npm.** | Human decision, then Build | It would need tests, which this repo deliberately doesn't have. That's an open decision, not a default. |

## Done

- Calibration for pinch and fist, with per-step validation, live try-its, a fist-precedence guard and partial re-calibration. **Not yet verified live (M1).**
- Hold-still and comfortable-area captures; adaptation profile (smoothing, gain, target size, dwell).
- Record and replay through the tracker interface, with consent per recording, world landmarks and phase marks.
- Benchmark runner: leave-one-person-out, two baselines, bootstrap CIs, flicker, engage time and the worst-off person.
- Control surface: ISO 9241-9 pointing, scroll and drag, counterbalanced study, JSON export.
- Reusable core (`src/core.ts`) with an enforced module boundary.
- Landing page and app design system.
- 2026-12: calibration captures start and finish predictably. They sample the median-filtered ratio, bridge single-frame glitches, restart quietly when the hand leaves the pose, and show a hint when a pose never registers.

## Won't do, on purpose

- **An on-screen keyboard, word prediction, or control of the whole computer.** Free OS tools already do this better, and with Attune you can only control its own page.
- **Any condition names, diagnosis, screening or tremor-frequency output.** Attune describes how a hand moves, never why.
- **Using depth.** Depth from apparent palm width is the least precise signal in the system, so nothing in Attune depends on it.
- **New Sketch-mode features.** Sketch mode is frozen.
