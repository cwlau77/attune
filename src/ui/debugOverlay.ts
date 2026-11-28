export interface DebugInfo {
  fps: number;
  pinchRatio: number | null;
  pinching: boolean;
  drawing: boolean;
  erasing: boolean;
  fistRatio: number | null;
  /**
   * Present only when the diagnostics instrument is enabled (`?diag`). When absent,
   * the range and flicker readouts are omitted rather than shown as empty — they are
   * meaningless without a recording buffer behind them.
   */
  diagnostics?: {
    rollingRange: { min: number; max: number } | null;
    flickerCount: number;
  };
}

/** MediaPipe hand topology: each finger from the wrist (0) or its knuckle, plus the palm. */
const FINGERS = [
  [0, 1, 2, 3, 4],
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [0, 17, 18, 19, 20],
  [5, 9, 13, 17],
];
const PALM = [0, 1, 5, 9, 13, 17];
const TIPS = [4, 8, 12, 16, 20];

/** "debug": the original dots and readout (Sketch mode, frozen). "hand": the lit hand
 *  rendering for the Control mode camera tile. */
export type OverlayStyle = "debug" | "hand";

export class DebugOverlay {
  private ctx: CanvasRenderingContext2D;
  private visible = true;
  private style: OverlayStyle = "debug";
  /** 0..1 fade so the hand eases in when it appears instead of popping. */
  private presence = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for overlay canvas");
    this.ctx = ctx;
    this.resize();
  }

  resize(): void {
    // The hand style renders at device resolution; debug keeps 1x so Sketch is unchanged.
    const dpr = this.style === "hand" ? window.devicePixelRatio || 1 : 1;
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
  }

  setStyle(style: OverlayStyle): void {
    this.style = style;
    this.resize();
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.canvas.hidden = !v;
    // Hiding the canvas zeroes clientWidth/clientHeight, which resize() reads to set
    // the backing store. Without this, toggling off then resizing the window leaves
    // the backing store at 0x0, and it is never restored until the next resize while
    // visible — so the overlay would stay blank forever after toggling back on.
    if (v) this.resize();
  }

  isVisible(): boolean {
    return this.visible;
  }

  draw(landmarks: { x: number; y: number }[] | null, info: DebugInfo): void {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (this.style === "hand") return this.drawHand(landmarks, info);
    if (!this.visible) return;

    // Mirroring convention: this canvas is mirrored in CSS identically to the video,
    // so normalized landmark coords map directly with no flip here.
    if (landmarks) {
      ctx.fillStyle = "#0f0";
      for (const lm of landmarks) {
        ctx.beginPath();
        ctx.arc(lm.x * canvas.width, lm.y * canvas.height, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Text must be un-mirrored or it renders backwards under the CSS flip.
    ctx.save();
    ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
    ctx.fillStyle = info.pinching ? "#ff0" : "#eee";
    ctx.font = "14px ui-monospace, monospace";
    const ratio = info.pinchRatio === null ? "--" : info.pinchRatio.toFixed(3);
    const lines = [
      `fps ${info.fps.toFixed(0)}`,
      `pinch ratio ${ratio}`,
      `pinching ${info.pinching}`,
      `drawing ${info.drawing}`,
      `erasing ${info.erasing}`,
      `fist ratio ${info.fistRatio === null ? "--" : info.fistRatio.toFixed(3)}`,
    ];
    if (info.diagnostics) {
      const r = info.diagnostics.rollingRange;
      lines.push(
        `range ${r ? `${r.min.toFixed(4)}-${r.max.toFixed(4)}` : "--"}`,
        `flickers ${info.diagnostics.flickerCount}`,
      );
    }
    lines.push(landmarks ? "hand: present" : "hand: none");
    // Laid out sequentially rather than at fixed y offsets, so optional lines cannot
    // leave a gap in the middle of the readout.
    lines.forEach((line, i) => ctx.fillText(line, 12, 24 + i * 20));
    ctx.restore();
  }

  /**
   * The lit hand: a translucent palm, glowing bones and bright fingertips, drawn in two
   * passes (a wide soft stroke, then a crisp core) rather than with canvas shadowBlur,
   * which is far more expensive per frame. The pinch point shows the actual gap between
   * thumb and index as a ring that lights indigo when the pinch registers; a fist tints it rose.
   */
  private drawHand(landmarks: { x: number; y: number }[] | null, info: DebugInfo): void {
    const { ctx, canvas } = this;
    this.presence += ((landmarks ? 1 : 0) - this.presence) * 0.2;
    if (!landmarks || this.presence < 0.02) return;
    const W = canvas.width, H = canvas.height;
    const p = (i: number) => ({ x: landmarks[i].x * W, y: landmarks[i].y * H });
    // Scale every stroke to the hand's on-screen size so a near or far hand looks alike.
    const scale = Math.hypot(p(5).x - p(17).x, p(5).y - p(17).y);
    // Cool white for the hand, rose for a fist; the pinch itself lights in the indigo family.
    const tint = info.erasing ? "249, 107, 170" : "222, 228, 255";
    ctx.save();
    ctx.globalAlpha = this.presence;
    ctx.lineCap = ctx.lineJoin = "round";

    // Palm.
    const g = ctx.createLinearGradient(p(0).x, p(0).y, p(9).x, p(9).y);
    g.addColorStop(0, `rgba(${tint}, 0.04)`);
    g.addColorStop(1, `rgba(${tint}, 0.16)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    PALM.forEach((i, k) => (k ? ctx.lineTo(p(i).x, p(i).y) : ctx.moveTo(p(i).x, p(i).y)));
    ctx.closePath();
    ctx.fill();

    const bones = (width: number, alpha: number) => {
      ctx.strokeStyle = `rgba(${tint}, ${alpha})`;
      ctx.lineWidth = width;
      for (const f of FINGERS) {
        ctx.beginPath();
        f.forEach((i, k) => (k ? ctx.lineTo(p(i).x, p(i).y) : ctx.moveTo(p(i).x, p(i).y)));
        ctx.stroke();
      }
    };
    bones(scale * 0.34, 0.1); // glow
    bones(scale * 0.11, 0.55); // core

    // Joints, brighter at the fingertips.
    for (let i = 1; i < 21; i++) {
      const tip = TIPS.includes(i);
      ctx.fillStyle = `rgba(${tint}, ${tip ? 0.95 : 0.7})`;
      ctx.beginPath();
      ctx.arc(p(i).x, p(i).y, scale * (tip ? 0.07 : 0.045), 0, Math.PI * 2);
      ctx.fill();
    }

    // Pinch point: the ring spans the real thumb-index gap.
    if (!info.erasing) {
      const a = p(4), b = p(8);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const r = Math.max(Math.hypot(a.x - b.x, a.y - b.y) / 2, scale * 0.08);
      ctx.strokeStyle = info.pinching ? "rgba(185, 180, 255, 1)" : `rgba(${tint}, 0.45)`;
      ctx.lineWidth = scale * 0.035;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
      ctx.stroke();
      if (info.pinching) {
        ctx.fillStyle = "rgba(102, 94, 253, 0.38)";
        ctx.beginPath();
        ctx.arc(mx, my, r * 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
