import "./landing.css";
import Lenis from "lenis";
import { mountGradient } from "./gradient";
import { createHand, lerpPose, OPEN, PINCH, FIST, type Pt } from "./hand";

document.documentElement.classList.add("js");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = <T extends Element>(s: string) => document.querySelector<T>(s)!;
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

// Smooth scroll. Off under reduced motion: native scrolling is the respectful default there.
const lenis = still ? null : new Lenis({ autoRaf: true, anchors: { offset: -64 } });

// Hero title: one span per word for the entrance (BlurText, ported to CSS).
const title = $<HTMLElement>("[data-split]");
title.innerHTML = title.textContent!
  .trim()
  .split(/\s+/)
  .map((w, i) => `<span class="w" style="--i:${i}">${w}</span>`)
  .join(" ");

mountGradient($<HTMLCanvasElement>("[data-gradient]"), still);

// Nav gains its frosted background once the page moves.
const nav = $<HTMLElement>("[data-nav]");
const onScroll = () => {
  nav.classList.toggle("is-stuck", scrollY > 8);
  updateSteps();
};

/* ---------- Hero product loop: the cursor travels the ISO ring, the hand pinches on arrival ---------- */
const ring = $<HTMLElement>("[data-ring]");
const ORDER = [0, 5, 1, 6, 2, 7, 3, 8, 4]; // the app's ISO 9241-9 order
const targets = Array.from({ length: 9 }, (_, i) => {
  const a = (i / 9) * Math.PI * 2 - Math.PI / 2;
  const t = document.createElement("span");
  t.className = "t";
  t.style.left = `${50 + Math.cos(a) * 46}%`;
  t.style.top = `${50 + Math.sin(a) * 46}%`;
  ring.append(t);
  return { x: 0.5 + Math.cos(a) * 0.46, y: 0.5 + Math.sin(a) * 0.46, el: t };
});
const cursor = $<HTMLElement>("[data-cursor]");
const hits = $<HTMLElement>("[data-hits]");
const chip = $<HTMLElement>("[data-pinch-chip]");
const heroHand = createHand($<SVGSVGElement>('[data-hand="hero"]'));
const STEP_MS = 1300; // move 850ms, press 250ms, release

function ringPoint(i: number): Pt {
  const r = ring.getBoundingClientRect();
  const p = ring.offsetParent!.getBoundingClientRect();
  return [r.left - p.left + targets[i].x * r.width, r.top - p.top + targets[i].y * r.height];
}

function heroFrame(ms: number) {
  const n = Math.floor(ms / STEP_MS);
  const k = (ms % STEP_MS) / STEP_MS;
  const from = ORDER[n % 9];
  const to = ORDER[(n + 1) % 9];
  const m = ease(clamp01(k / 0.65));
  const [ax, ay] = ringPoint(from);
  const [bx, by] = ringPoint(to);
  cursor.style.transform = `translate(${ax + (bx - ax) * m}px, ${ay + (by - ay) * m}px)`;
  const press = k > 0.68 && k < 0.88;
  cursor.classList.toggle("is-press", press);
  targets.forEach((t, i) => {
    t.el.classList.toggle("is-target", i === to);
    t.el.classList.toggle("is-hit", i === to && k > 0.7);
  });
  hits.textContent = `Hits ${((n % 9) + (k > 0.7 ? 1 : 0)) % 10} / 9`;
  chip.classList.toggle("on", press);
  // Pinch closes as the cursor lands; the hand drifts with the cursor.
  const close = k < 0.6 ? 0 : k < 0.72 ? (k - 0.6) / 0.12 : k < 0.86 ? 1 : 1 - (k - 0.86) / 0.14;
  const tx = targets[to].x - 0.5;
  const ty = targets[to].y - 0.5;
  const fx = targets[from].x - 0.5;
  const fy = targets[from].y - 0.5;
  heroHand.draw(lerpPose(OPEN, PINCH, ease(clamp01(close))), (fx + (tx - fx) * m) * -14, (fy + (ty - fy) * m) * 10 + 4, 0.78);
}

/* ---------- Setup: the pinned chapters, driven by scroll position ---------- */
const STEPS = [
  { title: "Your pinch", text: "Touch your thumb and index finger together, and hold." },
  { title: "Your fist", text: "Close your hand into a fist, and hold." },
  { title: "Hold still", text: "Rest your hand where it's comfortable, open and relaxed, and keep it there." },
  { title: "Your comfortable area", text: "Slowly move your hand around the area you can reach without stretching." },
];
const setup = $<HTMLElement>("[data-steps]");
const stepEls = [...setup.querySelectorAll<HTMLLIElement>(".steps li")];
const stepTitle = $<HTMLElement>("[data-step-title]");
const stepText = $<HTMLElement>("[data-step-text]");
const stepBar = $<HTMLElement>("[data-step-bar]");
const box = $<HTMLElement>("[data-box]");
const setupHand = createHand($<SVGSVGElement>('[data-hand="setup"]'));
let stepIdx = -1;
let stepLocal = 0;

function updateSteps() {
  const r = setup.getBoundingClientRect();
  const span = r.height - innerHeight;
  const p = clamp01(-r.top / span) * 0.9999;
  const idx = Math.floor(p * 4);
  stepLocal = p * 4 - idx;
  if (idx !== stepIdx) {
    stepIdx = idx;
    stepEls.forEach((li, i) => li.classList.toggle("is-on", i === idx));
    stepTitle.textContent = STEPS[idx].title;
    stepText.textContent = STEPS[idx].text;
    box.classList.toggle("on", idx === 3);
  }
  // The capture bar only fills once the pose is held, as in the app.
  stepBar.style.setProperty("--p", String(clamp01((stepLocal - 0.25) / 0.6)));
}

function setupFrame(ms: number) {
  const hold = ease(clamp01(stepLocal / 0.25));
  const s = 0.95;
  if (stepIdx === 0) setupHand.draw(lerpPose(OPEN, PINCH, hold), 0, -12, s);
  else if (stepIdx === 1) setupHand.draw(lerpPose(OPEN, FIST, hold), 0, -12, s);
  else if (stepIdx === 2) {
    // A resting hand still moves a little: small jitter, never zero.
    const j = still ? 0 : 0.6;
    setupHand.draw(OPEN, Math.sin(ms / 97) * j + Math.sin(ms / 41) * j * 0.5, -12 + Math.cos(ms / 113) * j, s);
  } else {
    const a = ms / 900;
    setupHand.draw(OPEN, Math.cos(a) * 9, -14 + Math.sin(a * 1.3) * 6, 0.8);
  }
}

/* ---------- One animation loop for both product visuals, paused when off-screen ---------- */
const live = new Set<Element>();
const io = new IntersectionObserver((entries) => {
  for (const e of entries) e.isIntersecting ? live.add(e.target) : live.delete(e.target);
});
const heroEl = $<HTMLElement>(".hero-visual");
io.observe(heroEl);
io.observe(setup);

function frame(ms: number) {
  requestAnimationFrame(frame);
  if (live.has(heroEl)) heroFrame(still ? STEP_MS * 0.8 : ms);
  if (live.has(setup)) setupFrame(still ? 0 : ms);
}
requestAnimationFrame(frame);

// The chart's bars draw once, the first time it is on screen.
const chart = $<HTMLElement>("[data-chart]");
new IntersectionObserver(
  ([e], obs) => {
    if (e.isIntersecting) {
      chart.classList.add("is-in");
      obs.disconnect();
    }
  },
  { threshold: 0.4 },
).observe(chart);

if (lenis) lenis.on("scroll", onScroll);
else addEventListener("scroll", onScroll, { passive: true });
addEventListener("resize", updateSteps);
onScroll();
