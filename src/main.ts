import "./style.css";
import { startCamera, CameraError } from "./camera";
import { createHandTracker, TrackerError } from "./tracking/handTracker";
import { HandOverlay } from "./ui/handOverlay";
import { showFatalError } from "./ui/errorDisplay";
import { pinchRatio, fistRatio } from "./tracking/gestures";
import { HandInputSource } from "./tracking/handInput";
import { measureDepth } from "./tracking/depth";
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

async function boot(): Promise<void> {
  let video: HTMLVideoElement;
  let tracker: Awaited<ReturnType<typeof createHandTracker>>;

  try {
    video = await startCamera();
    console.log("[attune] camera ready", video.videoWidth, "x", video.videoHeight);

    // The camera tile takes the ACTUAL stream ratio, not the requested one: otherwise the
    // video is cropped by object-fit: cover while the overlay is not, and landmarks
    // (normalised against the full camera frame) would not line up with the picture.
    if (video.videoHeight > 0) {
      document.documentElement.style.setProperty("--cam-aspect", `${video.videoWidth} / ${video.videoHeight}`);
    }

    tracker = await createHandTracker();
  } catch (err) {
    if (err instanceof CameraError || err instanceof TrackerError) {
      showFatalError(err.message);
      return;
    }
    throw err;
  }

  const overlay = new HandOverlay(document.querySelector<HTMLCanvasElement>("#overlay")!);
  window.addEventListener("resize", () => overlay.resize());
  const handInput = new HandInputSource();

  let uncalibrated = applyProfile();
  const calibration = new CalibrationSession();
  const control = new ControlSurface(() =>
    calibration.start(uncalibrated.length === 1 ? uncalibrated[0] : undefined),
  );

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
    control.setCalibrationOffer(offer);
  }

  // The frame that ENDS calibration must not reach the surface: the gesture that completed
  // the flow is still held, so a pinch finishing the try-it would press whatever is under
  // the cursor.
  let suppressInput = false;
  const calibrationUI = new CalibrationUI(() => {
    calibration.skip();
    refreshCalibrationOffer();
    suppressInput = true;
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

  function frame(): void {
    requestAnimationFrame(frame);

    const now = performance.now();

    const source = replay?.loaded ? replay : tracker;
    const landmarks = source.detect(video, now);
    const input = handInput.update(landmarks, now);
    const recorded = recorder?.push(now, landmarks, source.fresh, source.handedness, input, source.world ?? null);
    if (recorded) testPanel?.onRecorded(recorded);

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
      suppressInput = true;
    }
    if (!calibration.isActive) {
      if (suppressInput) suppressInput = false;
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

    control.signals(input);
    overlay.draw(landmarks, input);
  }

  requestAnimationFrame(frame);
}

void boot();
