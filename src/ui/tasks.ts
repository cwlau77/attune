import type { AdaptProfile } from "../adapt/derive";
import type { Trial } from "../adapt/fitts";
import { throughput } from "../adapt/fitts";

/** The Control surface's three evaluation tasks. Positions are arena pixels. Press and
 *  release come from a pinch, a mouse button or a dwell; cancel comes from a fist. */

export type Pt = { x: number; y: number };
export type TaskId = "pointing" | "scroll" | "drag";
export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export interface TaskResult {
  summary: Record<string, number>;
  raw: unknown;
}

export interface Task {
  press(p: Pt, t: number): void;
  move(p: Pt, t: number): void;
  release(p: Pt, t: number): void;
  cancel(): void;
  layout(): void;
  dispose(): void;
}
type Done = (r: TaskResult) => void;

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

/** Everything the surface needs to know about a task, in one place. */
export const TASKS: Record<
  TaskId,
  { name: string; how: string; create: (arena: HTMLElement, profile: AdaptProfile, done: Done) => Task; describe: (s: Record<string, number>) => string }
> = {
  pointing: {
    name: "Pointing",
    how: "select the highlighted circle each time.",
    create: pointingTask,
    describe: (s) => `${s.throughput.toFixed(2)} bits/s, ${s.misses} of ${s.trials} missed, ${(s.mtMs / 1000).toFixed(2)}s per target`,
  },
  scroll: {
    name: "Scroll",
    how: "grab the page and move it until the marked line sits on the centre line, then let go.",
    create: (arena, _profile, done) => scrollTask(arena, done),
    describe: (s) => `${(s.timeMs / 1000).toFixed(1)}s, ${s.grabs} grabs, ${Math.round(s.overshootPx)}px overshoot`,
  },
  drag: {
    name: "Drag",
    how: "move each letter into the bin with the same letter.",
    create: (arena, _profile, done) => dragTask(arena, done),
    describe: (s) => `${(s.timeMs / 1000).toFixed(1)}s, ${s.dropsOutside} missed drops, ${s.cancels} cancels`,
  },
};
export const TASK_IDS = Object.keys(TASKS) as TaskId[];
