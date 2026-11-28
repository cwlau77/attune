import { SCENE_WIDTH, SCENE_HEIGHT } from "../config";
import type { HandInput } from "../tracking/types";
import { setMinCutoff, resetMinCutoff } from "../tracking/smoothingStore";
import type { AdaptProfile } from "../adapt/derive";
import { DEFAULT_PROFILE, currentProfile } from "../adapt/derive";
import type { Trial } from "../adapt/fitts";
import { throughput } from "../adapt/fitts";
import { download } from "./download";

const SESSIONS_KEY = "attune.sessions";

type Pt = { x: number; y: number };
type Condition = "adaptive" | "fixed";
type TaskId = "pointing" | "scroll" | "drag";
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const TASK_NAMES: Record<TaskId, string> = { pointing: "Pointing", scroll: "Scroll", drag: "Drag" };

interface TaskResult {
  summary: Record<string, number>;
  raw: unknown;
}

/** One task on the surface. Positions are arena pixels. Press/release come from a pinch,
 *  a mouse button or a dwell; cancel comes from a fist. */
interface Task {
  press(p: Pt, t: number): void;
  move(p: Pt, t: number): void;
  release(p: Pt, t: number): void;
  cancel(): void;
  layout(): void;
  dispose(): void;
}
type Done = (r: TaskResult) => void;

interface Session {
  schema: 2;
  participant: string | null;
  condition: Condition;
  task: TaskId;
  startedAt: string;
  profile: AdaptProfile;
  summary: Record<string, number>;
  raw: unknown;
}

function loadSessions(): unknown[] {
  try {
    const s = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "[]");
    return Array.isArray(s) ? s : [];
  } catch {
    return [];
  }
}

const el = (cls: string, parent: HTMLElement, text = "") => {
  const d = document.createElement("div");
  d.className = cls;
  d.textContent = text;
  parent.append(d);
  return d;
};

// ---------------------------------------------------------------------------------------
// Pointing: ISO 9241-9 multi-directional ring, effective-width throughput.

const RING_N = 9;
/** Nominal target diameters and ring diameter, as fractions of the arena height. */
const WIDTHS = [0.06, 0.12];
const RING_D = 0.6;

function pointingTask(arena: HTMLElement, profile: AdaptProfile, done: Done): Task {
  const targets = Array.from({ length: RING_N }, () => el("control-target", arena));
  let wi = 0;
  /** Selections in the current width; the first only starts the sequence. */
  let step = 0;
  let lastAt = 0;
  const trials: Trial[] = [];
  const order = (s: number) => (s * Math.ceil(RING_N / 2)) % RING_N; // 0,5,1,6,2,7,3,8,4

  const ring = () => {
    const { width: w, height: h } = arena.getBoundingClientRect();
    const radius = (RING_D * h) / 2;
    const centres = Array.from({ length: RING_N }, (_, i) => {
      const a = (2 * Math.PI * i) / RING_N - Math.PI / 2;
      return { x: w / 2 + radius * Math.cos(a), y: h / 2 + radius * Math.sin(a) };
    });
    return { centres, diameter: Math.max(WIDTHS[wi], profile.minTarget) * h };
  };
  const layout = () => {
    const { centres, diameter } = ring();
    targets.forEach((t, i) => {
      t.style.width = t.style.height = `${diameter}px`;
      t.style.left = `${centres[i].x - diameter / 2}px`;
      t.style.top = `${centres[i].y - diameter / 2}px`;
      t.classList.toggle("current", i === order(step));
    });
  };
  layout();

  return {
    press(at, now) {
      const { centres, diameter } = ring();
      const to = centres[order(step)];
      if (step > 0) {
        const from = centres[order(step - 1)];
        trials.push({ from, to, at, mt: now - lastAt, w: diameter, d: dist(from, to), hit: dist(at, to) <= diameter / 2 });
      }
      lastAt = now;
      if (++step > RING_N) {
        step = 0;
        if (++wi >= WIDTHS.length) {
          const mt = trials.reduce((a, t) => a + t.mt, 0) / trials.length;
          return done({
            summary: { throughput: throughput(trials), misses: trials.filter((t) => !t.hit).length, trials: trials.length, mtMs: mt },
            raw: trials,
          });
        }
      }
      layout();
    },
    move() {},
    release() {},
    cancel() {},
    layout,
    dispose: () => targets.forEach((t) => t.remove()),
  };
}

// ---------------------------------------------------------------------------------------
// Scroll: grab the page and drag it until the marked line sits on the centre line.

const SCROLL_LINES = 60;
const SCROLL_TARGET = 47;
/** Content pixels moved per pixel of hand travel, like a touch drag with some gain. */
const SCROLL_GAIN = 2;

function scrollTask(arena: HTMLElement, done: Done): Task {
  const view = el("scroll-view", arena);
  const content = el("scroll-content", view);
  for (let i = 1; i <= SCROLL_LINES; i++) el(i === SCROLL_TARGET ? "scroll-line target" : "scroll-line", content, `Line ${i}`);
  el("scroll-centre", view);
  const target = content.children[SCROLL_TARGET - 1] as HTMLElement;
  const start = performance.now();
  let grab: { y: number; top: number } | null = null;
  let grabs = 0;
  /** Most negative (target minus centre) distance seen: how far the line was pulled past. */
  let minOffset = Infinity;

  const offset = () => {
    const centre = view.clientHeight / 2;
    return target.offsetTop + target.offsetHeight / 2 - view.scrollTop - centre;
  };
  const inside = (p: Pt) => {
    const v = view.getBoundingClientRect(), a = arena.getBoundingClientRect();
    return p.x >= v.left - a.left && p.x <= v.right - a.left && p.y >= v.top - a.top && p.y <= v.bottom - a.top;
  };

  return {
    press(p) {
      if (!inside(p)) return;
      grab = { y: p.y, top: view.scrollTop };
      grabs++;
    },
    move(p) {
      if (!grab) return;
      view.scrollTop = grab.top - (p.y - grab.y) * SCROLL_GAIN;
      minOffset = Math.min(minOffset, offset());
    },
    release() {
      if (!grab) return;
      grab = null;
      if (Math.abs(offset()) <= target.offsetHeight / 2) {
        done({
          summary: { timeMs: performance.now() - start, grabs, overshootPx: Math.max(0, -minOffset) },
          raw: null,
        });
      }
    },
    cancel() {
      grab = null;
    },
    layout() {},
    dispose: () => view.remove(),
  };
}

// ---------------------------------------------------------------------------------------
// Drag: move each item into the bin with the same letter.

const DRAG_ITEMS = ["A", "B", "A", "B"];

function dragTask(arena: HTMLElement, done: Done): Task {
  const bins = ["A", "B"].map((k) => el("drag-bin", arena, k));
  const items = DRAG_ITEMS.map((k) => el("drag-item", arena, k));
  const placed = new Set<number>();
  const start = performance.now();
  let held: { i: number; dx: number; dy: number } | null = null;
  let outside = 0;
  let cancels = 0;

  const home = (i: number) => {
    const { width: w, height: h } = arena.getBoundingClientRect();
    return { x: w * 0.2, y: h * (0.2 + 0.18 * i) };
  };
  const put = (e: HTMLElement, p: Pt) => {
    e.style.left = `${p.x - e.offsetWidth / 2}px`;
    e.style.top = `${p.y - e.offsetHeight / 2}px`;
  };
  const layout = () => {
    const { width: w, height: h } = arena.getBoundingClientRect();
    bins.forEach((b, i) => put(b, { x: w * 0.75, y: h * (0.3 + 0.4 * i) }));
    items.forEach((it, i) => !placed.has(i) && held?.i !== i && put(it, home(i)));
  };
  const hit = (e: HTMLElement, p: Pt) => {
    const r = e.getBoundingClientRect(), a = arena.getBoundingClientRect();
    return p.x >= r.left - a.left && p.x <= r.right - a.left && p.y >= r.top - a.top && p.y <= r.bottom - a.top;
  };
  layout();

  return {
    press(p) {
      const i = items.findIndex((it, k) => !placed.has(k) && hit(it, p));
      if (i < 0) return;
      const r = items[i].getBoundingClientRect(), a = arena.getBoundingClientRect();
      held = { i, dx: p.x - (r.left - a.left + r.width / 2), dy: p.y - (r.top - a.top + r.height / 2) };
      items[i].classList.add("held");
    },
    move(p) {
      if (held) put(items[held.i], { x: p.x - held.dx, y: p.y - held.dy });
    },
    release(p) {
      if (!held) return;
      const { i } = held;
      held = null;
      items[i].classList.remove("held");
      const bin = bins.find((b) => b.textContent === DRAG_ITEMS[i] && hit(b, p));
      if (bin) {
        placed.add(i);
        items[i].classList.add("placed");
        if (placed.size === items.length) {
          done({ summary: { timeMs: performance.now() - start, dropsOutside: outside, cancels }, raw: null });
        }
      } else {
        outside++;
        put(items[i], home(i));
      }
    },
    cancel() {
      if (!held) return;
      items[held.i].classList.remove("held");
      put(items[held.i], home(held.i));
      held = null;
      cancels++;
    },
    layout,
    dispose: () => [...bins, ...items].forEach((e) => e.remove()),
  };
}

// ---------------------------------------------------------------------------------------

/**
 * The Control surface: a hand-driven 2D cursor running pointing, scroll and drag tasks,
 * with an adaptive on/off toggle. Reads only HandInput: pinching = press/hold, erasing
 * (fist) = cancel. Every action also works with the mouse (WCAG 2.5.4).
 */
export class ControlSurface {
  private root = document.createElement("section");
  private arena = document.createElement("div");
  private cursor = document.createElement("div");
  private status = document.createElement("p");
  private toggleBtn = document.createElement("button");

  private adaptive = false;
  private profile: AdaptProfile = DEFAULT_PROFILE;
  private pos: Pt = { x: 0, y: 0 };
  private wasPinching = false;
  private wasFist = false;
  private dwellAnchor: Pt | null = null;
  private dwellSince = 0;
  private dwellArmed = true;
  /** Dwell toggles hold for scroll/drag: one dwell presses, the next releases. */
  private dwellHolding = false;

  private task: Task | null = null;
  private taskId: TaskId | null = null;
  private startedAt = "";
  /** Remaining study steps, run in order; null outside a study. */
  private study: { participant: string; steps: [Condition, TaskId][]; total: number } | null = null;

  constructor() {
    this.root.id = "control";
    this.root.hidden = true;
    const bar = el("control-bar", this.root);
    const button = (label: string, run: () => void) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.onclick = run;
      bar.append(b);
      return b;
    };
    bar.append(this.toggleBtn);
    // Any manual action ends a study in progress, so its remaining steps cannot resume later.
    this.toggleBtn.onclick = () => { this.study = null; this.setAdaptive(!this.adaptive); };
    (Object.keys(TASK_NAMES) as TaskId[]).forEach((id) => button(TASK_NAMES[id], () => { this.study = null; this.startTask(id); }));
    button("Run study", () => this.startStudy());
    button("Export results", () => download(`attune-sessions-${Date.now()}.json`, loadSessions()));

    this.arena.className = "control-arena";
    this.cursor.className = "control-cursor";
    this.root.append(this.arena, this.status);
    this.arena.append(this.cursor);
    this.status.className = "control-status";
    this.status.setAttribute("aria-live", "polite");

    let mouseDown = false;
    const at = (e: MouseEvent) => {
      const r = this.arena.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    this.arena.addEventListener("mousedown", (e) => { mouseDown = true; this.task?.press(at(e), performance.now()); });
    this.arena.addEventListener("mousemove", (e) => mouseDown && this.task?.move(at(e), performance.now()));
    window.addEventListener("mouseup", (e) => { if (mouseDown) this.task?.release(at(e), performance.now()); mouseDown = false; });

    document.querySelector("#stage")!.append(this.root);
    window.addEventListener("resize", () => this.task?.layout());
    this.setAdaptive(false);
    this.status.textContent = "Pick a task, or Run study. Pinch (or click) to select; a fist cancels a drag.";
  }

  setActive(on: boolean): void {
    this.root.hidden = !on;
    // Geometry reads the arena's size, which is zero while hidden.
    if (on) this.task?.layout();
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
    this.stopTask();
  }

  private stopTask(): void {
    this.task?.dispose();
    this.task = null;
    this.taskId = null;
    this.dwellHolding = false;
  }

  private startTask(id: TaskId): void {
    this.stopTask();
    this.taskId = id;
    this.startedAt = new Date().toISOString();
    const done: Done = (r) => this.finish(r);
    this.task =
      id === "pointing" ? pointingTask(this.arena, this.profile, done)
      : id === "scroll" ? scrollTask(this.arena, done)
      : dragTask(this.arena, done);
    const how: Record<TaskId, string> = {
      pointing: "select the highlighted circle each time.",
      scroll: "grab the page and move it until the marked line sits on the centre line, then let go.",
      drag: "move each letter into the bin with the same letter.",
    };
    const prefix = this.study ? `Study ${this.study.total - this.study.steps.length}/${this.study.total} · ` : "";
    this.status.textContent = `${prefix}${TASK_NAMES[id]}, ${this.adaptive ? "adaptive" : "fixed"}: ${how[id]}`;
  }

  /** Counterbalanced: odd participant numbers start fixed, even start adaptive. */
  private startStudy(): void {
    const participant = prompt("Participant ID (e.g. P01 — no names):")?.trim();
    if (!participant) return;
    const n = parseInt(participant.replace(/\D/g, ""), 10) || 1;
    const order: Condition[] = n % 2 ? ["fixed", "adaptive"] : ["adaptive", "fixed"];
    const steps = order.flatMap((c) => (Object.keys(TASK_NAMES) as TaskId[]).map((t) => [c, t] as [Condition, TaskId]));
    this.study = { participant, steps, total: steps.length };
    this.nextStudyStep();
  }

  private nextStudyStep(): void {
    const step = this.study!.steps.shift()!;
    if ((step[0] === "adaptive") !== this.adaptive) this.setAdaptive(step[0] === "adaptive");
    this.startTask(step[1]);
  }

  private finish(r: TaskResult): void {
    const session: Session = {
      schema: 2,
      participant: this.study?.participant ?? null,
      condition: this.adaptive ? "adaptive" : "fixed",
      task: this.taskId!,
      startedAt: this.startedAt,
      profile: this.profile,
      summary: r.summary,
      raw: r.raw,
    };
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify([...loadSessions(), session]));
    } catch {
      // Storage blocked: the result is still shown, just not kept.
    }
    const s = r.summary;
    const line =
      session.task === "pointing"
        ? `${s.throughput.toFixed(2)} bits/s, ${s.misses} of ${s.trials} missed, ${(s.mtMs / 1000).toFixed(2)}s per target`
        : session.task === "scroll"
          ? `${(s.timeMs / 1000).toFixed(1)}s, ${s.grabs} grabs, ${Math.round(s.overshootPx)}px overshoot`
          : `${(s.timeMs / 1000).toFixed(1)}s, ${s.dropsOutside} missed drops, ${s.cancels} cancels`;
    this.stopTask();
    if (this.study && this.study.steps.length) {
      this.status.textContent = `Saved (${line}). Next task starting…`;
      setTimeout(() => this.nextStudyStep(), 1500);
      return;
    }
    const finishedStudy = this.study !== null;
    this.study = null;
    this.status.textContent = `${TASK_NAMES[session.task]}, ${session.condition}: ${line}. Saved.${finishedStudy ? " Study complete — Export results." : ""}`;
  }

  /** Per frame, while the surface is showing. */
  update(input: HandInput, nowMs: number): void {
    this.cursor.hidden = !input.present;
    if (!input.present) {
      if (this.wasPinching) this.task?.release(this.pos, nowMs);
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
    const { width: w, height: h } = this.arena.getBoundingClientRect();
    this.pos = { x: Math.min(1, Math.max(0, cx)) * w, y: Math.min(1, Math.max(0, cy)) * h };
    this.cursor.style.transform = `translate(${this.pos.x}px, ${this.pos.y}px)`;

    if (input.pinching && !this.wasPinching) this.task?.press(this.pos, nowMs);
    this.task?.move(this.pos, nowMs);
    if (!input.pinching && this.wasPinching) this.task?.release(this.pos, nowMs);
    this.wasPinching = input.pinching;

    if (input.erasing && !this.wasFist) {
      this.task?.cancel();
      this.dwellHolding = false;
    }
    this.wasFist = input.erasing;

    if (this.adaptive && this.profile.selection === "dwell") this.dwell(nowMs, h);
  }

  /** Select by holding the cursor still for dwellMs. Disarmed after each dwell until the
   *  cursor moves away, or a still hand would keep firing on the same spot. */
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
    if (!this.dwellArmed || held < this.profile.dwellMs) return;
    this.dwellArmed = false;
    if (this.taskId === "pointing" || !this.dwellHolding) {
      this.task?.press(this.pos, nowMs);
      this.dwellHolding = this.taskId !== "pointing";
    } else {
      this.task?.release(this.pos, nowMs);
      this.dwellHolding = false;
    }
  }
}
