export interface ControlHandlers {
  onClear(): void;
  /** Returns the new visibility state so the label can be updated. */
  onToggleDebug(): boolean;
  onResetView(): void;
  onCalibrate(): void;
}

export function initControls(handlers: ControlHandlers): void {
  const clearBtn = document.querySelector<HTMLButtonElement>("#clear");
  const debugBtn = document.querySelector<HTMLButtonElement>("#toggle-debug");
  const resetViewBtn = document.querySelector<HTMLButtonElement>("#reset-view");
  const calibrateBtn = document.querySelector<HTMLButtonElement>("#calibrate");
  if (!clearBtn || !debugBtn || !resetViewBtn || !calibrateBtn)
    throw new Error("control buttons missing from index.html");

  clearBtn.addEventListener("click", () => handlers.onClear());
  debugBtn.addEventListener("click", () => {
    const visible = handlers.onToggleDebug();
    debugBtn.textContent = `Debug: ${visible ? "on" : "off"}`;
  });
  resetViewBtn.addEventListener("click", () => handlers.onResetView());
  calibrateBtn.addEventListener("click", () => handlers.onCalibrate());
}
