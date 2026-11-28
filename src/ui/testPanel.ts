import { KEY } from "../tracking/calibration/storage";
import { verifyFixture } from "../tracking/calibration/derive";
import { verifyMotion } from "../tracking/calibration/motion";
import { verifyAdapt } from "../adapt/derive";
import type { HandInput } from "../tracking/types";
import type { PinchDiagnostics } from "./diagnostics";
import type { Recorder, Recording, ReplayTracker } from "../tracking/replay";
import { verifyReplay, verifyJitter } from "../tracking/replay";
import type { Cue } from "../tracking/replay";
import { TASK_SCRIPT, runBenchmark, verifyBenchmark } from "../tracking/benchmark";

const RECORD_MS = 10000;

function download(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = name;
  a.click();
  // Revoking synchronously can cancel the download before Chrome has read the blob.
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** ?diag-only panel: live signal lights, the calibration checks, and record/replay, so
 *  nobody has to paste console commands. */
export function initTestPanel(diag: PinchDiagnostics, recorder: Recorder, replay: ReplayTracker) {
  const panel = document.createElement("aside");
  panel.id = "test-panel";
  panel.innerHTML = `
    <h3>Live</h3>
    <div class="signals">
      <span class="signal" data-k="present">Hand</span>
      <span class="signal" data-k="pinching">Pinch</span>
      <span class="signal" data-k="erasing">Fist</span>
    </div>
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
    <p class="status" aria-live="polite">Ready.</p>`;
  const status = panel.querySelector<HTMLParagraphElement>(".status")!;
  const signals = [...panel.querySelectorAll<HTMLSpanElement>(".signal")];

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
    status.textContent = [verifyFixture(), verifyMotion(), verifyAdapt()].every(Boolean) ? "Fixture: PASS" : "Fixture: FAIL (details in console)";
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
    const ok = confirm(
      `Record ${ms / 1000} seconds of hand movement?\n\nOnly hand landmark positions are saved, ` +
        "as a file downloaded to this computer. No video or images.",
    );
    if (!ok) return;
    recorder.start(label, ms, performance.now());
    status.textContent = `Recording ${ms / 1000}s… move normally.`;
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

  // Scripted task: big on-screen cues, recorded with the cue times for the benchmark.
  const CUE_TEXT: Record<Cue["pose"], string> = { open: "Open hand", pinch: "Pinch", fist: "Fist" };
  const cueEl = document.createElement("div");
  cueEl.id = "task-cue";
  cueEl.hidden = true;
  document.body.append(cueEl);
  let pendingCues: Cue[] | null = null;
  const recordTask = async () => {
    const id = prompt("Participant ID (e.g. P01 — no names):")?.trim();
    if (!id) return;
    const total = TASK_SCRIPT.reduce((a, s) => a + s.ms, 0);
    const before = recorder.active;
    record(`task-${id}`, total);
    if (before || !recorder.active) return; // declined consent
    pendingCues = [];
    let t = performance.now();
    for (const step of TASK_SCRIPT) {
      pendingCues.push({ t0: t, t1: t + step.ms, pose: step.pose });
      cueEl.textContent = CUE_TEXT[step.pose];
      cueEl.hidden = false;
      await new Promise((r) => setTimeout(r, step.ms));
      t += step.ms;
    }
    cueEl.hidden = true;
  };
  button("bench", "Record task", recordTask);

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
          "shipped miss": p.shipped.miss, "shipped false": p.shipped.falseActivation,
          "own miss": p.own.miss, "own false": p.own.falseActivation,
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
    update(input: HandInput): void {
      for (const s of signals) s.classList.toggle("on", input[s.dataset.k as keyof HandInput] === true);
    },
    onRecorded(rec: Recording): void {
      if (pendingCues) rec.cues = pendingCues;
      pendingCues = null;
      last = rec;
      download(`attune-${rec.label}-${rec.recordedAt.replace(/[:.]/g, "-")}.json`, rec);
      status.textContent = `Saved ${rec.frames.length} frames. Press Check replay.`;
    },
  };
}
