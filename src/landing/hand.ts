/** A 21-point hand in the app's lit-hand style, drawn into an SVG (100 x 100 box).
 *  Poses are hand-placed MediaPipe landmark layouts, not tracking output. */
export type Pt = [number, number];

// prettier-ignore
export const OPEN: Pt[] = [
  [50, 92],
  [39, 84], [30, 75], [24, 66], [19, 58],
  [40, 58], [37, 43], [35, 34], [34, 26],
  [50, 56], [50, 39], [50, 29], [50, 20],
  [59, 58], [61, 43], [62, 34], [63, 27],
  [67, 63], [71, 52], [73, 45], [75, 38],
];
// prettier-ignore
export const PINCH: Pt[] = [
  [50, 92],
  [39, 84], [31, 76], [27, 66], [30, 55.5],
  [40, 58], [36, 46], [31, 46], [30.5, 53.5],
  [50, 56], [50, 39], [50, 29], [50, 20],
  [59, 58], [61, 43], [62, 34], [63, 27],
  [67, 63], [71, 52], [73, 45], [75, 38],
];
// prettier-ignore
export const FIST: Pt[] = [
  [50, 92],
  [39, 84], [33, 76], [36, 68], [43, 66],
  [40, 58], [38, 50], [41, 60], [43, 63],
  [50, 56], [49, 48], [50, 58], [51, 62],
  [59, 58], [58, 51], [58, 60], [57, 63],
  [67, 63], [65, 56], [64, 63], [62, 65],
];

// prettier-ignore
const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[0,17],[17,18],[18,19],[19,20]];
const PALM = [0, 1, 5, 9, 13, 17];
const TIPS = new Set([4, 8, 12, 16, 20]);
const NS = "http://www.w3.org/2000/svg";

export function lerpPose(a: Pt[], b: Pt[], t: number): Pt[] {
  return a.map(([x, y], i) => [x + (b[i][0] - x) * t, y + (b[i][1] - y) * t]);
}

export function createHand(svg: SVGSVGElement) {
  const el = (tag: string, cls: string) => {
    const e = document.createElementNS(NS, tag);
    e.setAttribute("class", cls);
    svg.append(e);
    return e;
  };
  const palm = el("polygon", "palm");
  const glow = el("path", "glow");
  const bone = el("path", "bone");
  const ring = el("circle", "ring");
  const joints = Array.from({ length: 21 }, (_, i) => {
    const c = el("circle", TIPS.has(i) ? "tip" : "joint");
    c.setAttribute("r", TIPS.has(i) ? "1.7" : "1.1");
    return c;
  });

  return {
    draw(p: Pt[], dx = 0, dy = 0, scale = 1) {
      const q = p.map(([x, y]): Pt => [50 + (x - 50) * scale + dx, 50 + (y - 50) * scale + dy]);
      palm.setAttribute("points", PALM.map((i) => q[i].join(",")).join(" "));
      const d = BONES.map(([a, b]) => `M${q[a][0]} ${q[a][1]}L${q[b][0]} ${q[b][1]}`).join("");
      glow.setAttribute("d", d);
      bone.setAttribute("d", d);
      q.forEach(([x, y], i) => {
        joints[i].setAttribute("cx", String(x));
        joints[i].setAttribute("cy", String(y));
      });
      // The pinch ring spans the real thumb-index gap and fills when they meet.
      const [tx, ty] = q[4];
      const [ix, iy] = q[8];
      const gap = Math.hypot(tx - ix, ty - iy);
      ring.setAttribute("cx", String((tx + ix) / 2));
      ring.setAttribute("cy", String((ty + iy) / 2));
      ring.setAttribute("r", String(Math.max(2.6, gap / 2 + 2)));
      // Fist reads off the middle fingertip curled toward the wrist; a fist hides the ring.
      const curled = Math.hypot(q[12][0] - q[0][0], q[12][1] - q[0][1]) < 40 * scale;
      svg.classList.toggle("is-fist", curled);
      ring.classList.toggle("on", gap < 4 && !curled);
      ring.style.opacity = curled ? "0" : String(Math.min(1, Math.max(0, (24 * scale - gap) / (10 * scale))));
    },
  };
}
