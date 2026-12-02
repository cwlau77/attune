import { KEY } from "../tracking/calibration/storage";
import { verifyFixture } from "../tracking/calibration/derive";
import { verifyMotion } from "../tracking/calibration/motion";
import { verifyAdapt } from "../adapt/derive";
import { verifyFitts } from "../adapt/fitts";
import type { PinchDiagnostics } from "./diagnostics";
import type { Recorder, Recording, ReplayTracker } from "../tracking/replay";
import { verifyReplay, verifyJitter } from "../tracking/replay";
import type { Cue } from "../tracking/replay";
import { TASK_SCRIPT, runBenchmark, verifyBenchmark } from "../tracking/benchmark";

import { download } from "./download";

const RECORD_MS = 10000;


/** ?diag-only panel: live signal lights, the calibration checks, and record/replay, so
 *  nobody has to paste console commands. */
export function initTestPanel(
  diag: PinchDiagnostics,
  recorder: Recorder,
  replay: ReplayTracker,
  hooks: { calibrate: () => Promise<void> },
) {
  const panel = document.createElement("aside");
  panel.id = "test-panel";
  panel.innerHTML = `<details><summary>Researcher tools</summary><div class="drawer">
    <h3>Checks</h3>
    <div class="group" data-g="checks"></div>
    <h3>Measure a hand</h3>
    <div class="group" data-g="measure"></div>
    <h3>Record &amp; replay</h3>
    <div class="group" data-g="replay"></div>
    <h3>Benchmark</h3>
    <div class="group" data-g="bench"></div>
    <input type="file" accept="application/json,.json" hidden>
    <input type="file" accept="application/json,.json" multiple hidden data-bench>
    <p class="status" aria-live="polite">Ready.</p></div></details>`;
  const status = panel.querySelector<HTMLParagraphElement>(".status")!;

  const button = (group: string, label: string, run: () => void | Promise<void>) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => void run();
    panel.querySelector(`[data-g="${group}"]`)!.append(b);
  };

  const rewrite = (value: string | null) => {
    if (value === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, value);
    location.reload();
  };

  button("checks", "1 · Fresh start", () => rewrite(null));
  button("checks", "4 · Corrupt profile", () =>
    rewrite('{"schema":1,"capturedAt":"x","gestures":{"pinch":{"ratioVersion":1,"thresholds":{"on":0.9,"off":0.2}}}}'),
  );
  button("checks", "5 · Forget fist only", () => {
    const raw = localStorage.getItem(KEY);
    const p = raw ? JSON.parse(raw) : null;
    if (!p?.gestures?.fist) {
      status.textContent = "Calibrate both gestures first.";
      return;
    }
    delete p.gestures.fist;
    rewrite(JSON.stringify(p));
  });
  button("checks", "6 · Check fixture", () => {
    status.textContent = [verifyFixture(), verifyMotion(), verifyAdapt(), verifyFitts()].every(Boolean) ? "Fixture: PASS" : "Fixture: FAIL (details in console)";
  });

  // Measure someone's hand and copy the numbers to paste back.
  const results: unknown[] = [];
  const measure = (label: string) => async () => {
    for (let s = 3; s > 0; s--) {
      status.textContent = `Hold ${label} in ${s}…`;
      await new Promise((r) => setTimeout(r, 1000));
    }
    status.textContent = `Measuring ${label}… keep holding`;
    results.push(await diag.sample(label));
    try {
      await navigator.clipboard.writeText(JSON.stringify(results, null, 1));
      status.textContent = `Copied ${results.length} measurement(s). Paste them to Claude.`;
    } catch {
      status.textContent = "Copy failed; results are in the console.";
    }
  };
  button("measure", "Pinched", measure("pinched"));
  button("measure", "Open hand", measure("open"));

  // Record & replay. Consent is asked per recording: the file holds hand landmark
  // positions only, never video, and it stays on this computer unless the user shares it.
  let last: Recording | null = null;
  const record = (label = "session", ms = RECORD_MS) => {
    const what = Number.isFinite(ms) ? `${ms / 1000} seconds of hand movement` : "calibration and a 30-second task";
    const ok = confirm(
      `Record ${what}?\n\nOnly hand landmark positions are saved, ` +
        "as a file downloaded to this computer. No video or images.",
    );
    if (!ok) return;
    recorder.start(label, ms, performance.now());
    status.textContent = Number.isFinite(ms) ? `Recording ${ms / 1000}s… move normally.` : "Recording… calibrate first.";
  };
  const load = (rec: Recording) => {
    last = rec;
    replay.load(rec);
    status.textContent = `Replaying "${rec.label}" (${rec.frames.length} frames).`;
  };
  const file = panel.querySelector<HTMLInputElement>('input[type="file"]:not([data-bench])')!;
  file.onchange = async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    try {
      const rec = JSON.parse(await f.text()) as Recording;
      if (rec.version !== 1 || !Array.isArray(rec.frames) || rec.frames.length === 0) throw new Error();
      load(rec);
    } catch {
      status.textContent = "That file isn't an Attune recording.";
    }
  };
  button("replay", "Record 10 s", () => record());
  button("replay", "Replay file…", () => file.click());
  button("replay", "Stop replay", () => {
    replay.stop();
    status.textContent = "Back to the live camera.";
  });
  button("replay", "Check replay", () => {
    if (!last) {
      status.textContent = "Record or load a recording first.";
      return;
    }
    const a = verifyReplay(last);
    const b = verifyJitter();
    status.textContent = `Replay ${a ? "PASS" : "FAIL"} · Jitter ${b ? "PASS" : "FAIL"} (details in console)`;
  });

  // Scripted task: calibration, then big on-screen cues, all in ONE recording. Including the
  // calibration keeps its raw capture in the corpus, so any future calibration method can be
  // re-run on the same people; the cue times are what the benchmark scores.
  const cueEl = document.createElement("div");
  cueEl.id = "task-cue";
  cueEl.hidden = true;
  document.body.append(cueEl);
  let pendingCues: Cue[] | null = null;
  const recordTask = async () => {
    const id = prompt("Participant ID (e.g. P01 — no names):")?.trim();
    if (!id) return;
    const before = recorder.active;
    record(`task-${id}`, Infinity);
    if (before || !recorder.active) return; // declined consent
    await hooks.calibrate();
    status.textContent = "Recording the task… follow the cues.";
    pendingCues = [];
    let t = performance.now();
    for (const step of TASK_SCRIPT) {
      pendingCues.push({ t0: t, t1: t + step.ms, pose: step.pose, text: step.text });
      cueEl.textContent = step.text;
      cueEl.hidden = false;
      await new Promise((r) => setTimeout(r, step.ms));
      t += step.ms;
    }
    cueEl.hidden = true;
    recorder.stop();
  };
  button("bench", "Record calibration + task", recordTask);

  const benchFiles = panel.querySelector<HTMLInputElement>("input[data-bench]")!;
  benchFiles.onchange = async () => {
    const files = [...(benchFiles.files ?? [])];
    benchFiles.value = "";
    try {
      const corpus = await Promise.all(files.map(async (f) => JSON.parse(await f.text()) as Recording));
      const report = runBenchmark(corpus);
      console.table(
        report.people.map((p) => ({
          person: p.person,
          "shipped miss": p.shipped.miss, "shipped false": p.shipped.falseActivation, "shipped flicker": p.shipped.flicker,
          "own miss": p.own.miss, "own false": p.own.falseActivation, "own flicker": p.own.flicker,
          "own engage ms": p.own.engageMs,
          "pooled miss": p.pooled?.miss ?? NaN, "pooled false": p.pooled?.falseActivation ?? NaN,
        })),
      );
      console.log("[attune] benchmark", report);
      await navigator.clipboard.writeText(JSON.stringify(report, null, 1)).catch(() => {});
      status.textContent =
        `Benchmark on ${report.n} people. K1 ${report.k1.trips ? "TRIPS" : "ok"}, ` +
        `K2 ${report.k2.trips === null ? "n/a (need 3+)" : report.k2.trips ? "TRIPS" : "ok"}. Copied.`;
    } catch {
      status.textContent = "Couldn't read those files as task recordings.";
    }
  };
  button("bench", "Run benchmark…", () => benchFiles.click());
  button("bench", "Check stats", () => {
    status.textContent = verifyBenchmark() ? "Stats: PASS" : "Stats: FAIL (details in console)";
  });

  (window as any).attuneReplay = {
    record,
    load,
    stop: () => replay.stop(),
    injectJitter: (hz: number, amplitude: number) => (replay.jitter = { hz, amplitude }),
    clearJitter: () => (replay.jitter = null),
    verify: verifyReplay,
    verifyJitter,
  };

  document.body.append(panel);
  return {
    onRecorded(rec: Recording): void {
      if (pendingCues) rec.cues = pendingCues;
      pendingCues = null;
      last = rec;
      download(`attune-${rec.label}-${rec.recordedAt.replace(/[:.]/g, "-")}.json`, rec);
      status.textContent = `Saved ${rec.frames.length} frames. Press Check replay.`;
    },
  };
}
