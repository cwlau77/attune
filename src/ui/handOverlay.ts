/** What the overlay needs from the composed input. */
export interface OverlayInfo {
  pinching: boolean;
  erasing: boolean;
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

/** The lit hand drawn over the camera tile, so a person can see what the tracker sees. */
export class HandOverlay {
  private ctx: CanvasRenderingContext2D;
  /** 0..1 fade so the hand eases in when it appears instead of popping. */
  private presence = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for overlay canvas");
    this.ctx = ctx;
    this.resize();
  }

  /** Backing store at device resolution. Call when the tile changes size. */
  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
  }

  /**
   * The lit hand: a translucent palm, glowing bones and bright fingertips, drawn in two
   * passes (a wide soft stroke, then a crisp core) rather than with canvas shadowBlur,
   * which is far more expensive per frame. The pinch point shows the actual gap between
   * thumb and index as a ring that lights indigo when the pinch registers; a fist tints it rose.
   */
  draw(landmarks: { x: number; y: number }[] | null, info: OverlayInfo): void {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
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
