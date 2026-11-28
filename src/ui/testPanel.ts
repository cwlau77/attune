import { KEY } from "../tracking/calibration/storage";
import { verifyFixture } from "../tracking/calibration/derive";
import type { HandInput } from "../tracking/types";
import type { PinchDiagnostics } from "./diagnostics";

/** ?diag-only panel for the calibration manual pass: live signal lights plus one button
 *  per check, so nobody has to paste console commands. Returns a per-frame update. */
export function initTestPanel(diag: PinchDiagnostics): (input: HandInput) => void {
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
    status.textContent = verifyFixture() ? "Fixture: PASS" : "Fixture: FAIL (details in console)";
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

  document.body.append(panel);
  return (input) => {
    for (const s of signals) s.classList.toggle("on", input[s.dataset.k as keyof HandInput] === true);
  };
}
