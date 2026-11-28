import type { CalibrationState } from "../tracking/calibration/session";

/** Renders CalibrationState into the overlay. Never sees landmarks — the session hands
 *  it a UI-shaped snapshot, the same split HandInputSource keeps with the scene. */
export class CalibrationUI {
  private root = document.querySelector<HTMLDivElement>("#calibration")!;
  private title = document.querySelector<HTMLHeadingElement>("#calib-title")!;
  private instruction = document.querySelector<HTMLParagraphElement>("#calib-instruction")!;
  private bar = document.querySelector<HTMLSpanElement>("#calib-bar")!;
  private error = document.querySelector<HTMLParagraphElement>("#calib-error")!;
  private noHand = document.querySelector<HTMLParagraphElement>("#calib-nohand")!;
  private ready = document.querySelector<HTMLParagraphElement>("#calib-ready")!;

  constructor(onSkip: () => void) {
    document.querySelector<HTMLButtonElement>("#calib-skip")!
      .addEventListener("click", onSkip);
  }

  render(state: CalibrationState): void {
    this.root.hidden = !state.active;
    if (!state.active) return;
    this.title.textContent = state.title;
    this.instruction.textContent = state.instruction;
    this.bar.style.width = `${(state.progress * 100).toFixed(1)}%`;
    this.ready.hidden = !state.settling;
    this.error.hidden = state.error === null;
    // The error persists through the retry, so label it as history, not the current read.
    this.error.textContent = state.error ? `Last try: ${state.error}` : "";
    this.noHand.hidden = state.handPresent;
  }
}
