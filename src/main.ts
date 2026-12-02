import "./style.css";
import * as THREE from "three";
import { startCamera, CameraError } from "./camera";
import { createHandTracker, TrackerError } from "./tracking/handTracker";
import { DebugOverlay } from "./ui/debugOverlay";
import { showFatalError } from "./ui/errorDisplay";
import { pinchRatio, fistRatio } from "./tracking/gestures";
import { createScene, SceneError } from "./scene/setup";
import { HandInputSource } from "./tracking/handInput";
import { measureDepth } from "./tracking/depth";
import { StrokeManager } from "./scene/strokeManager";
import { initControls } from "./ui/controls";
import { initToolbar } from "./ui/toolbar";
import { PinchDiagnostics } from "./ui/diagnostics";
import { initTestPanel } from "./ui/testPanel";
import { ControlSurface } from "./ui/control";
import { Recorder, ReplayTracker } from "./tracking/replay";
import { verifyFixture } from "./tracking/calibration/derive";
import { verifyMotion, loadMotion } from "./tracking/calibration/motion";
import { currentProfile, verifyAdapt } from "./adapt/derive";
import {
  loadProfile,
  saveGesture,
  markSkipped,
  applyProfile,
  uncalibratedGestures,
  hasStoredProfile,
  isStorageReadable,
} from "./tracking/calibration/storage";
import { CalibrationSession } from "./tracking/calibration/session";
import { CalibrationUI } from "./ui/calibration";
import { viewToWorld } from "./scene/viewMapping";
import { STROKE_COLOR, STROKE_EMISSIVE_INTENSITY, CURSOR_RADIUS_SCALE } from "./config";

async function boot(): Promise<void> {
  let video: HTMLVideoElement;
  let tracker: Awaited<ReturnType<typeof createHandTracker>>;
  let sceneCtx: ReturnType<typeof createScene>;

  try {
    video = await startCamera();
    console.log("[attune] camera ready", video.videoWidth, "x", video.videoHeight);

    // The stage's default aspect-ratio (4/3) is just a placeholder until the real
    // stream dimensions are known. #video, #overlay, and #scene all span the stage's
    // full bounds, so the stage must match the ACTUAL camera ratio, not the requested
    // one — otherwise the video is cropped by object-fit: cover while the overlay and
    // scene canvases are not, and landmark/fingertip coordinates (normalized against
    // the full camera frame) will not align with what's on screen.
    if (video.videoHeight > 0) {
      const stage = document.querySelector<HTMLDivElement>("#stage");
      if (stage) {
        stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
        // The Control mode camera tile must match too, or the overlay misaligns the same way.
        document.documentElement.style.setProperty("--cam-aspect", `${video.videoWidth} / ${video.videoHeight}`);
      }
    }

    tracker = await createHandTracker();
    sceneCtx = createScene(document.querySelector<HTMLCanvasElement>("#scene")!);
  } catch (err) {
    if (err instanceof CameraError || err instanceof TrackerError || err instanceof SceneError) {
      showFatalError(err.message);
      return;
    }
    throw err;
  }

  // Unit sphere, scaled per frame to the selected brush radius — so the cursor previews
  // both the colour and the thickness of the stroke it is about to draw. A fixed pink
  // sphere gave no feedback until a stroke already existed.
  const cursorMaterial = new THREE.MeshStandardMaterial({
    color: STROKE_COLOR,
    emissive: STROKE_COLOR,
    emissiveIntensity: STROKE_EMISSIVE_INTENSITY,
  });
  const cursor = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 16), cursorMaterial);
  sceneCtx.scene.add(cursor);

  // Reused each frame by viewToWorld() to avoid a per-frame allocation.
  const worldTip = new THREE.Vector3();

  const overlayCanvas = document.querySelector<HTMLCanvasElement>("#overlay")!;
  const overlay = new DebugOverlay(overlayCanvas);
  window.addEventListener("resize", () => {
    overlay.resize();
    sceneCtx.resize();
  });

  let lastFrameMs = performance.now();
  let fps = 0;
  const handInput = new HandInputSource();
  const strokes = new StrokeManager(sceneCtx.scene);

  let uncalibrated = applyProfile();
  const calibration = new CalibrationSession();
  const calibrateBtn = document.querySelector<HTMLButtonElement>("#calibrate");
  const startCalibration = () => {
    // End any live stroke first. Feeding one hand-lost frame reuses the existing
    // path rather than making StrokeManager.endActive() public.
    strokes.update({ tip: worldTip, pinching: false, drawing: false, erasing: false, present: false });
    calibration.start(uncalibrated.length === 1 ? uncalibrated[0] : undefined);
  };
  // Control is the product and the default screen; #sketch is the original drawing app.
  const control = new ControlSurface(startCalibration);

  /**
   * Recomputes the OFFER — the passive marker on the Calibrate button, which never opens
   * anything by itself. Run at boot and again whenever a session ends: a targeted run
   * that completes must drop the marker, or the button keeps relaunching the same
   * single-gesture flow forever.
   *
   * Read-only on purpose (uncalibratedGestures, not applyProfile): with storage blocked
   * the thresholds just derived are live in memory and unpersistable, and re-applying
   * would reset them to defaults.
   */
  function refreshCalibrationOffer(): void {
    uncalibrated = uncalibratedGestures();
    const profile = loadProfile();
    // A bare skip record gets no marker — spec §4.6: skipped at the intro means defaults,
    // no auto-launch AND no offer. `uncalibrated.length > 0` alone is true after a skip.
    const offer = profile !== null && profile.skipped !== true && uncalibrated.length > 0;
    if (calibrateBtn) calibrateBtn.textContent = offer ? "Calibrate •" : "Calibrate";
    control.setCalibrationOffer(offer);
  }

  // The frame that ENDS calibration must not draw: the gesture that completed the flow is
  // still being held, so a fist finishing the erase try-it would reach StrokeManager as
  // erasing:true and delete whatever stroke happened to be near the cursor.
  let suppressDraw = false;
  const calibrationUI = new CalibrationUI(() => {
    calibration.skip();
    refreshCalibrationOffer();
    suppressDraw = true;
  });

  // AUTO-LAUNCH on exactly one condition: the key is absent. That absence IS first-run
  // detection — there is deliberately no second "hasSeenIntro" flag. Every other case (a
  // missing gesture, a stale ratioVersion, a corrupt profile) only OFFERS, via the marker
  // above, and never opens a wizard by itself: a storage bug that tripped the range check
  // every load would otherwise trap the user in a flow they cannot escape. Unreadable
  // storage does not auto-launch either — markSkipped()'s write is swallowed too, so the
  // wizard would return on every single load with no way to suppress it.
  if (!hasStoredProfile() && isStorageReadable()) calibration.start();
  else refreshCalibrationOffer();

  // Measurement instrumentation is opt-in via ?diag. It is a development tool: it
  // records every frame into a ring buffer, exposes a window global, and needs a second
  // measureDepth() call per frame. Gated on a URL param rather than import.meta.env.DEV
  // because this project is run through `npm run dev` for everything, so a DEV check
  // would leave it permanently on and gate nothing.
  const diagEnabled = new URLSearchParams(window.location.search).has("diag");
  const diagnostics = diagEnabled ? new PinchDiagnostics() : null;
  let testPanel: ReturnType<typeof initTestPanel> | null = null;
  let calibrationDone: (() => void) | null = null;
  let lastCalibPhase = "";
  // ?diag only: a recording can stand in for the webcam tracker mid-session.
  const replay = diagnostics ? new ReplayTracker() : null;
  const recorder = diagnostics ? new Recorder() : null;
  if (diagnostics) {
    // Debug handle for console use: attuneDiag.sample("right-pinched"), .stats(), .reset()
    (window as any).attuneDiag = diagnostics;
    console.log(
      '[attune] diagnostics: attuneDiag.sample("right-pinched"), .stats(), .reset()',
    );
    (window as any).attuneCalib = {
      verify: verifyFixture,
      verifyMotion,
      loadMotion,
      loadProfile,
      saveGesture,
      markSkipped,
      applyProfile,
    };
    console.log("[attune] calibration: attuneCalib.verify()");
    (window as any).attuneAdapt = { verify: verifyAdapt, profile: currentProfile };
    testPanel = initTestPanel(diagnostics, recorder!, replay!, {
      // Full calibration, resolved when it ends (completed or skipped).
      calibrate: () =>
        new Promise<void>((resolve) => {
          calibrationDone = resolve;
          calibration.start();
        }),
    });
  }

  initControls({
    onClear: () => strokes.clear(),
    onToggleDebug: () => {
      const next = !overlay.isVisible();
      overlay.setVisible(next);
      return next;
    },
    onResetView: () => sceneCtx.resetView(),
    onCalibrate: startCalibration,
  });

  initToolbar({
    onColor: (color) => strokes.setColor(color),
    onRadius: (radius) => strokes.setRadius(radius),
    onUndo: () => strokes.undo(),
  });

  // Modes by hash. Outside Sketch the 3D scene is neither updated nor rendered.
  let sketch = false;
  const applyMode = () => {
    const next = location.hash === "#sketch";
    // Leaving Sketch mid-stroke: end the stroke the same way Calibrate does.
    if (sketch && !next) {
      strokes.update({ tip: worldTip, pinching: false, drawing: false, erasing: false, present: false });
    }
    sketch = next;
    document.body.dataset.mode = sketch ? "sketch" : "control";
    control.setActive(!sketch);
    // After the mode's CSS applies: the overlay canvas changes size between the two modes.
    overlay.setStyle(sketch ? "debug" : "hand");
  };
  window.addEventListener("hashchange", applyMode);
  applyMode();

  function frame(): void {
    requestAnimationFrame(frame);

    const now = performance.now();
    const dt = (now - lastFrameMs) / 1000;
    lastFrameMs = now;
    if (dt > 0) fps = fps * 0.9 + (1 / dt) * 0.1;

    const source = replay?.loaded ? replay : tracker;
    const landmarks = source.detect(video, now);
    const input = handInput.update(landmarks, now);
    const recorded = recorder?.push(now, landmarks, source.fresh, source.handedness, input, source.world ?? null);
    if (recorded) testPanel?.onRecorded(recorded);

    if (sketch) {
      // input.tip is view-relative; both consumers below need world coordinates.
      viewToWorld(input.tip, sceneCtx, worldTip);

      cursor.visible = input.present;
      cursor.position.copy(worldTip);
      // Cheap per-frame reads of two numbers; keeps the cursor honest when the user
      // changes colour or size mid-session without needing a change event.
      cursorMaterial.color.setHex(strokes.currentColor);
      cursorMaterial.emissive.setHex(strokes.currentColor);
      const r = strokes.currentRadius * CURSOR_RADIUS_SCALE;
      cursor.scale.set(r, r, r);
    }

    const wasCalibrating = calibration.isActive;
    const calibState = calibration.update(landmarks, input, now, source.fresh);
    calibrationUI.render(calibState);
    // Phase marks let a recording that includes calibration be cut into its raw captures.
    const phase = calibration.isActive ? `calibration ${calibState.phase}` : "";
    if (phase && phase !== lastCalibPhase) recorder?.mark(now, phase);
    lastCalibPhase = phase;
    if (wasCalibrating && !calibration.isActive) {
      recorder?.mark(now, "calibration end");
      calibrationDone?.();
      calibrationDone = null;
      refreshCalibrationOffer();
      control.refreshProfile();
      suppressDraw = true;
    }
    if (!calibration.isActive) {
      if (suppressDraw) suppressDraw = false;
      else if (sketch) strokes.update({ ...input, tip: worldTip });
      else control.update(input, now);
    }

    if (diagnostics && landmarks) {
      // Instrumentation only, and only under ?diag: a second measureDepth() call
      // alongside the one already inside HandInputSource, so the diagnostics buffer can
      // see the intermediate palmWidth/raw/z values used to settle Z_REF and Z_SCALE.
      const depth = measureDepth(landmarks);
      diagnostics.record({
        t: now,
        ratio: pinchRatio(landmarks),
        smoothed: handInput.smoothedPinchRatio,
        pinching: input.pinching,
        drawing: input.drawing,
        hand: source.handedness ?? "unknown",
        palmWidth: depth.palmWidth,
        depthRaw: depth.raw,
        z: depth.z,
        fistRaw: fistRatio(landmarks),
        fistSmoothed: handInput.smoothedFistRatio,
      });
    }

    if (!sketch) control.signals(input);

    overlay.draw(landmarks, {
      fps,
      pinchRatio: landmarks ? pinchRatio(landmarks) : null,
      pinching: input.pinching,
      drawing: input.drawing,
      erasing: input.erasing,
      fistRatio: landmarks ? fistRatio(landmarks) : null,
      diagnostics: diagnostics
        ? {
            rollingRange: diagnostics.rolling(),
            flickerCount: diagnostics.flickerCount,
          }
        : undefined,
    });
    if (sketch) sceneCtx.render();
  }

  requestAnimationFrame(frame);
}

void boot();
