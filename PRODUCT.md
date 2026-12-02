# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Study participants** (primary while a session runs): first-time users who sit in front of a laptop webcam, calibrate their hand, then do short pointing, scroll and drag tasks with hand gestures. They have never seen the app and must understand each step without help.
- **The researcher** (Cam), beside them: starts sessions, runs the counterbalanced study, records and replays hand data, exports results. Needs speed and clear state, and works in the `?diag` researcher panel.
- **Public demo viewers**: recruiters and developers opening the deployed app to judge the project. The first minute must explain itself.

## Product Purpose

Attune makes webcam hand-gesture input calibrate itself to the person using it, then measures whether that adaptation actually helps. Success is a defensible, published comparison of adaptive vs. fixed settings (leave-one-person-out on recorded hand data, plus a live pointing study), whatever the result.

## Positioning

Per-person calibration of webcam gesture thresholds and control parameters, evaluated against two fair baselines (the shipped defaults and defaults pooled from everyone else). It is an application of ability-based design to webcam gesture input, not a claim to have invented adaptation, and not an assistive-technology product.

## Operating Context

- Chrome on macOS, a laptop's built-in webcam, the person's hand held up or resting in front of it. Hands are busy, so on-screen controls are clicked with the mouse while the hand does the task.
- The live camera image is shown blurred and dimmed behind the interface.
- Flow: Calibrate (open hand, pinch, fist, hold still, comfortable area) → Control surface tasks (Pointing, Scroll, Drag) with an Adaptive on/off toggle → results saved locally and exported as JSON.
- Pages: a public landing page at `/` (explains the product in the first minute, never asks for the camera) and the app at `/app.html`.
- Modes in the app: Control (default) and Sketch (`#sketch`, the original 3D drawing app, frozen). `?diag` adds the researcher panel.

## Capabilities and Constraints

- Vanilla TypeScript and DOM, Vite. Dependencies frozen at six (Lenis on the landing page only); no UI framework; no backend; no network calls. All inference in the browser; video never leaves the device; only landmark-derived numbers are stored.
- Every gesture action also works with a mouse or keyboard (WCAG 2.5.4).
- Element ids in `app.html` are load-bearing (bound by id in code).
- Sketch mode must not change.

## Brand Commitments

- Name: Attune. Line: "Gesture input that calibrates itself to your hand."
- Voice: plain and behavioural. Never names a medical condition and never claims to diagnose, screen, monitor or treat. Describes hands by what they do (pinch opening, jitter, reach).

## Evidence on Hand

- No study results yet; none may be shown or implied. No users, testimonials, logos or metrics exist to display.

## Product Principles

1. The person's own hand is the reference: defaults are a fallback, not the truth.
2. Report the result whatever it is.
3. A first-timer must always know what to do next and whether the app can see their hand.
4. Design for a resting hand and short sessions.
5. Privacy by construction.

## Accessibility & Inclusion

WCAG 2.1 AA for contrast, focus and keyboard access on all controls; respect `prefers-reduced-motion`; every gesture has a non-gesture path.
