import { SCENE_WIDTH, SCENE_HEIGHT } from "../config";
import type { HandInput } from "../tracking/types";
import { setMinCutoff, resetMinCutoff } from "../tracking/smoothingStore";
import type { AdaptProfile } from "../adapt/derive";
import { DEFAULT_PROFILE, currentProfile } from "../adapt/derive";
import type { Trial } from "../adapt/fitts";
import { throughput } from "../adapt/fitts";
import { download } from "./download";

/** Ring of targets, ISO 9241-9 multi-directional style. */
const RING_N = 9;
/** Nominal target diameters and ring diameter, as fractions of the arena height. */
const WIDTHS = [0.06, 0.12];
const RING_D = 0.6;
const SESSIONS_KEY = "attune.sessions";

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

interface Session {
  schema: 1;
  condition: "adaptive" | "fixed";
  startedAt: string;
  profile: AdaptProfile;
  throughput: number;
  misses: number;
  trials: Trial[];
}

function loadSessions(): Session[] {
  try {
    const s = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "[]");
    return Array.isArray(s) ? s : [];
  } catch {
    return [];
  }
}

/**
 * The Control surface: a hand-driven 2D cursor running a pointing task, with an adaptive
 * on/off toggle. Reads only HandInput (pinching = click), the same contract the scene uses.
 * Every selection also works with a mouse click (WCAG 2.5.4).
 */
export class ControlSurface {
  private root = document.createElement("section");
  private arena = document.createElement("div");
  private cursor = document.createElement("div");
  private status = document.createElement("p");
  private toggleBtn = document.createElement("button");
  private targets: HTMLDivElement[] = [];

  private adaptive = false;
  private profile: AdaptProfile = DEFAULT_PROFILE;
  private pos: Pt = { x: 0, y: 0 };
  private wasPinching = false;
  private dwellAnchor: Pt | null = null;
  private dwellSince = 0;
  private dwellArmed = true;

  /** Running block state; null when no block is in progress. */
  private block: {
    widths: number[];
    wi: number;
    /** Selections made in the current width; the first only starts the sequence. */
    step: number;
    lastAt: number;
    trials: Trial[];
  } | null = null;

  constructor() {
    this.root.id = "control";
    this.root.hidden = true;
    const bar = document.createElement("div");
    bar.className = "control-bar";
    const start = document.createElement("button");
    start.textContent = "Start pointing test";
    start.onclick = () => this.startBlock();
    const exportBtn = document.createElement("button");
    exportBtn.textContent = "Export results";
    exportBtn.onclick = () => download(`attune-sessions-${Date.now()}.json`, loadSessions());
    this.toggleBtn.onclick = () => this.setAdaptive(!this.adaptive);
    this.status.className = "control-status";
    this.status.setAttribute("aria-live", "polite");
    bar.append(this.toggleBtn, start, exportBtn);
    this.arena.className = "control-arena";
    this.cursor.className = "control-cursor";
    this.arena.append(this.cursor);
    for (let i = 0; i < RING_N; i++) {
      const t = document.createElement("div");
      t.className = "control-target";
      this.arena.append(t);
      this.targets.push(t);
    }
    this.arena.addEventListener("click", (e) => {
      const r = this.arena.getBoundingClientRect();
      this.select({ x: e.clientX - r.left, y: e.clientY - r.top }, performance.now());
    });
    this.root.append(bar, this.arena, this.status);
    document.querySelector("#stage")!.append(this.root);
    window.addEventListener("resize", () => this.layout());
    this.setAdaptive(false);
    this.status.textContent = "Press Start, then pinch (or click) on the highlighted circle.";
  }

  setActive(on: boolean): void {
    this.root.hidden = !on;
    // Geometry reads the arena's size, which is zero while hidden.
    if (on) this.layout();
    // Adapted smoothing must never leak into Sketch mode.
    if (on && this.adaptive) setMinCutoff(this.profile.minCutoff);
    else resetMinCutoff();
  }

  private setAdaptive(on: boolean): void {
    this.adaptive = on;
    this.profile = on ? currentProfile() : DEFAULT_PROFILE;
    if (on) setMinCutoff(this.profile.minCutoff);
    else resetMinCutoff();
    this.toggleBtn.textContent = on ? "Adaptive: on" : "Adaptive: off";
    this.toggleBtn.classList.toggle("on", on);
    this.block = null;
    this.layout();
  }

  private arenaSize(): { w: number; h: number } {
    const r = this.arena.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  /** Target centres and the current diameter, in arena pixels. */
  private ring(widthFrac: number): { centres: Pt[]; diameter: number } {
    const { w, h } = this.arenaSize();
    const radius = (RING_D * h) / 2;
    const centres = Array.from({ length: RING_N }, (_, i) => {
      const a = (2 * Math.PI * i) / RING_N - Math.PI / 2;
      return { x: w / 2 + radius * Math.cos(a), y: h / 2 + radius * Math.sin(a) };
    });
    return { centres, diameter: Math.max(widthFrac, this.profile.minTarget) * h };
  }

  /** ISO order alternates across the ring: 0, 5, 1, 6, 2, 7, 3, 8, 4. */
  private targetIndex(step: number): number {
    return (step * Math.ceil(RING_N / 2)) % RING_N;
  }

  private layout(): void {
    const widthFrac = this.block ? this.block.widths[this.block.wi] : WIDTHS[0];
    const { centres, diameter } = this.ring(widthFrac);
    const current = this.block ? this.targetIndex(this.block.step) : -1;
    this.targets.forEach((t, i) => {
      t.style.width = t.style.height = `${diameter}px`;
      t.style.left = `${centres[i].x - diameter / 2}px`;
      t.style.top = `${centres[i].y - diameter / 2}px`;
      t.classList.toggle("current", i === current);
    });
  }

  private startBlock(): void {
    this.block = { widths: WIDTHS, wi: 0, step: 0, lastAt: 0, trials: [] };
    this.status.textContent = `${this.adaptive ? "Adaptive" : "Fixed"} test: select the highlighted circle each time.`;
    this.layout();
  }

  private select(at: Pt, nowMs: number): void {
    const b = this.block;
    if (!b) return;
    const { centres, diameter } = this.ring(b.widths[b.wi]);
    const to = centres[this.targetIndex(b.step)];
    if (b.step > 0) {
      const from = centres[this.targetIndex(b.step - 1)];
      b.trials.push({
        from, to, at, mt: nowMs - b.lastAt, w: diameter, d: dist(from, to), hit: dist(at, to) <= diameter / 2,
      });
    }
    b.lastAt = nowMs;
    b.step++;
    if (b.step > RING_N) {
      b.wi++;
      b.step = 0;
      if (b.wi >= b.widths.length) return this.finishBlock();
    }
    this.layout();
  }

  private finishBlock(): void {
    const b = this.block!;
    const session: Session = {
      schema: 1,
      condition: this.adaptive ? "adaptive" : "fixed",
      startedAt: new Date().toISOString(),
      profile: this.profile,
      throughput: throughput(b.trials),
      misses: b.trials.filter((t) => !t.hit).length,
      trials: b.trials,
    };
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify([...loadSessions(), session]));
    } catch {
      // Storage blocked: the result is still shown, just not kept.
    }
    const mt = b.trials.reduce((a, t) => a + t.mt, 0) / b.trials.length;
    this.status.textContent =
      `${session.condition}: ${session.throughput.toFixed(2)} bits/s, ` +
      `${session.misses} of ${b.trials.length} missed, ${(mt / 1000).toFixed(2)}s per target. Saved.`;
    this.block = null;
    this.layout();
  }

  /** Per frame, while the surface is showing. */
  update(input: HandInput, nowMs: number): void {
    this.cursor.hidden = !input.present;
    if (!input.present) {
      this.wasPinching = false;
      this.dwellAnchor = null;
      return;
    }
    // HandInput.tip is view-relative scene units; back to 0..1 of the (mirrored) frame...
    const sx = 0.5 + input.tip.x / SCENE_WIDTH;
    const sy = 0.5 - input.tip.y / SCENE_HEIGHT;
    // ...then map the comfortable box onto the whole arena (identity with no profile).
    // The reach box is in raw camera coordinates, so its x is mirrored to match.
    const r = this.profile.reach;
    const cx = 0.5 + (sx - (1 - (r.x0 + r.x1) / 2)) * this.profile.gain.x;
    const cy = 0.5 + (sy - (r.y0 + r.y1) / 2) * this.profile.gain.y;
    const { w, h } = this.arenaSize();
    this.pos = { x: Math.min(1, Math.max(0, cx)) * w, y: Math.min(1, Math.max(0, cy)) * h };
    this.cursor.style.transform = `translate(${this.pos.x}px, ${this.pos.y}px)`;

    if (input.pinching && !this.wasPinching) this.select(this.pos, nowMs);
    this.wasPinching = input.pinching;

    if (this.adaptive && this.profile.selection === "dwell") this.dwell(nowMs, h);
  }

  /** Select by holding the cursor still for dwellMs. Disarmed after each selection until
   *  the cursor moves away, or a still hand would keep selecting the same spot. */
  private dwell(nowMs: number, h: number): void {
    const radius = Math.max((this.profile.minTarget * h) / 2, 10);
    if (!this.dwellAnchor || dist(this.pos, this.dwellAnchor) > radius) {
      this.dwellAnchor = { ...this.pos };
      this.dwellSince = nowMs;
      this.dwellArmed = true;
      return;
    }
    const held = nowMs - this.dwellSince;
    this.cursor.style.setProperty("--dwell", this.dwellArmed ? String(Math.min(1, held / this.profile.dwellMs)) : "0");
    if (this.dwellArmed && held >= this.profile.dwellMs) {
      this.select(this.pos, nowMs);
      this.dwellArmed = false;
    }
  }
}
