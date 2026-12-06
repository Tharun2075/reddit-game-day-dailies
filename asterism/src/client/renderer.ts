// Canvas renderer, ported from the prototype (asterism-v2.html). Colours are the prototype's own.
import { mulberry32, parseEdge, type MiniStar, type Rgb, type Sky, type Star } from '../shared/sky.ts';

export const prefersReducedMotion =
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export type Pt = { x: number; y: number };
export type StarLike = { x: number; y: number };
export type HighlightMode = null | 'gold' | 'hint';

export type SkyView = {
  sky: Sky;
  isSolve: boolean;
  edges: string[];
  status: 'playing' | 'won' | 'lost';
  answer: string[] | null;
  motif: string;
  hintStarId: number | null;
  /** H2: one correct line, dashed gold. */
  hintEdge?: string | null;
  /** H3: the whole shape, traced faintly. */
  outline?: string[] | null;
  /** Lines the player drew that are in the shape (shown gold while playing). */
  known?: Set<string>;
  /** First-play demo: two real stars to tap, drawn on a ghost layer until the first tap. */
  demo?: [number, number] | null;
  selectedStarId: number | null;
  hoveredStarId: number | null;
  focusedStarId: number | null;
  hoveredEdgeKey: string | null;
  pointerNorm: { x: number; y: number; active: boolean };
  parallax: { x: number; y: number; tx: number; ty: number };
  solveAnim: number;
  canvasFocused: boolean;
  /** When each edge was drawn (performance.now()), for the draw-in beam. */
  edgeBorn?: Map<string, number>;
  /** When the last Check was pressed, for the feedback pulse. */
  checkPulseAt?: number;
};

const DRAW_IN_MS = 190;
const RIPPLE_MS = 520;

export const nebulaCanvas = document.createElement('canvas');
nebulaCanvas.width = 512;
nebulaCanvas.height = 512;
(function buildNebulaTexture() {
  const nctx = nebulaCanvas.getContext('2d');
  if (!nctx) return;
  const rand = mulberry32(42077);
  const clouds = [
    { x: 0.25, y: 0.3, r: 0.48, color: 'rgba(54, 102, 186, 0.14)' },
    { x: 0.72, y: 0.28, r: 0.44, color: 'rgba(104, 72, 168, 0.10)' },
    { x: 0.52, y: 0.68, r: 0.52, color: 'rgba(42, 118, 152, 0.11)' },
    { x: 0.8, y: 0.76, r: 0.36, color: 'rgba(245, 200, 107, 0.05)' },
    { x: 0.18, y: 0.75, r: 0.4, color: 'rgba(78, 112, 198, 0.09)' },
  ];
  for (const c of clouds) {
    const g = nctx.createRadialGradient(c.x * 512, c.y * 512, 8, c.x * 512, c.y * 512, c.r * 512);
    g.addColorStop(0, c.color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    nctx.fillStyle = g;
    nctx.fillRect(0, 0, 512, 512);
  }
  // Faint Milky Way band in the palette's own cool blue, for depth behind the stars.
  nctx.save();
  nctx.translate(256, 256);
  nctx.rotate(-0.5);
  const band = nctx.createLinearGradient(0, -120, 0, 120);
  band.addColorStop(0, 'rgba(184, 220, 255, 0)');
  band.addColorStop(0.5, 'rgba(184, 220, 255, 0.06)');
  band.addColorStop(1, 'rgba(184, 220, 255, 0)');
  nctx.fillStyle = band;
  nctx.fillRect(-400, -120, 800, 240);
  for (let i = 0; i < 520; i++) {
    const bx = (rand() - 0.5) * 760;
    const by = (rand() + rand() + rand() - 1.5) * 70;
    nctx.fillStyle = `rgba(184, 220, 255, ${0.03 + rand() * 0.05})`;
    nctx.fillRect(bx, by, 1.2, 1.2);
  }
  nctx.restore();
  for (let i = 0; i < 420; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const a = 0.015 + rand() * 0.03;
    nctx.fillStyle = `rgba(190, 218, 255, ${a})`;
    nctx.fillRect(x, y, 1.5, 1.5);
  }
})();

export type SkyRect = { w: number; h: number; dpr: number; size: number; ox: number; oy: number };

export class SkyProjector {
  rect: SkyRect = { w: 300, h: 300, dpr: 1, size: 280, ox: 10, oy: 10 };
  constructor(public canvas: HTMLCanvasElement) {}

  resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const box = parent.getBoundingClientRect();
    if (box.width < 10 || box.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(box.width * dpr);
    this.canvas.height = Math.round(box.height * dpr);
    const topSafe = 74;
    const botSafe = 24;
    const availW = box.width - 16;
    const availH = Math.max(180, box.height - topSafe - botSafe);
    const size = Math.min(availW, availH);
    const ox = (box.width - size) * 0.5;
    const oy = topSafe + (availH - size) * 0.5;
    this.rect = { w: box.width, h: box.height, dpr, size, ox, oy };
  }

  toScreen(nx: number, ny: number, parallax: { x: number; y: number }, factor = 1): Pt {
    const px = prefersReducedMotion ? 0 : parallax.x * factor;
    const py = prefersReducedMotion ? 0 : parallax.y * factor;
    return { x: this.rect.ox + nx * this.rect.size + px, y: this.rect.oy + ny * this.rect.size + py };
  }

  toNorm(sx: number, sy: number): Pt {
    return { x: (sx - this.rect.ox) / this.rect.size, y: (sy - this.rect.oy) / this.rect.size };
  }
}

/** Faint line-art behind a solved or archived constellation (rings, contour arcs, motif flourishes). */
export function drawConstellationArt(
  ctx: CanvasRenderingContext2D,
  starsMap: Record<string, StarLike>,
  edges: string[],
  motif: string,
  alpha: number,
  projectFn: (x: number, y: number) => Pt
): void {
  if (alpha <= 0.01 || edges.length === 0) return;
  const pts: Pt[] = [];
  const seen = new Set<number>();
  let cx = 0,
    cy = 0;
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const key of edges) {
    for (const id of parseEdge(key)) {
      const s = starsMap[id];
      if (!seen.has(id) && s) {
        seen.add(id);
        const p = projectFn(s.x, s.y);
        pts.push(p);
        cx += p.x;
        cy += p.y;
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
    }
  }
  if (pts.length < 2) return;
  cx /= pts.length;
  cy /= pts.length;
  const span = Math.max(30, Math.hypot(maxX - minX, maxY - minY));
  const rad = span * 0.62;
  ctx.save();
  ctx.strokeStyle = `rgba(245, 200, 107, ${0.14 * alpha})`;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 7]);
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = `rgba(184, 220, 255, ${0.1 * alpha})`;
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.84, -0.4, Math.PI * 1.15);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 1.07, Math.PI * 0.75, Math.PI * 1.78);
  ctx.stroke();
  ctx.strokeStyle = `rgba(245, 200, 107, ${0.16 * alpha})`;
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2;
    const r0 = rad * (i % 4 === 0 ? 0.94 : 0.97);
    const r1 = rad * (i % 4 === 0 ? 1.05 : 1.02);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.stroke();
  }
  ctx.strokeStyle = `rgba(245, 200, 107, ${0.2 * alpha})`;
  ctx.lineWidth = 1.15;
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = parseEdge(edges[i]!);
    const sa = starsMap[a];
    const sb = starsMap[b];
    if (!sa || !sb) continue;
    const p1 = projectFn(sa.x, sa.y);
    const p2 = projectFn(sb.x, sb.y);
    const mx = (p1.x + p2.x) * 0.5;
    const my = (p1.y + p2.y) * 0.5;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const bend = Math.min(26, len * 0.24) * (i % 2 === 0 ? 1 : -1);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(mx + nx * bend, my + ny * bend, p2.x, p2.y);
    ctx.stroke();
    ctx.strokeStyle = `rgba(184, 220, 255, ${0.11 * alpha})`;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(mx - nx * bend * 0.65, my - ny * bend * 0.65, p2.x, p2.y);
    ctx.stroke();
    ctx.strokeStyle = `rgba(245, 200, 107, ${0.2 * alpha})`;
  }
  const bw = Math.max(40, maxX - minX);
  const bh = Math.max(40, maxY - minY);
  ctx.strokeStyle = `rgba(245, 200, 107, ${0.24 * alpha})`;
  ctx.lineWidth = 1.25;
  if (motif === 'heron' || motif === 'crane' || motif === 'owl') {
    for (let w = 0; w < 3; w++) {
      const off = w * 8;
      ctx.beginPath();
      ctx.moveTo(cx - bw * 0.42, cy - bh * 0.1 + off);
      ctx.bezierCurveTo(cx - bw * 0.1, cy - bh * 0.58 + off, cx + bw * 0.36, cy - bh * 0.42 + off, cx + bw * 0.52, cy + bh * 0.08 + off * 0.5);
      ctx.stroke();
    }
  } else if (motif === 'boat' || motif === 'whale') {
    for (let w = 0; w < 2; w++) {
      const wy = maxY + 10 + w * 9;
      ctx.beginPath();
      ctx.moveTo(minX - 14, wy);
      ctx.bezierCurveTo(cx - bw * 0.25, wy - 6, cx + bw * 0.25, wy + 6, maxX + 14, wy);
      ctx.stroke();
    }
  } else if (motif === 'lantern' || motif === 'crown' || motif === 'compass') {
    for (let r = 0; r < 8; r++) {
      const ang = (r / 8) * Math.PI * 2 + Math.PI / 8;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rad * 0.42, cy + Math.sin(ang) * rad * 0.42);
      ctx.lineTo(cx + Math.cos(ang) * rad * 0.78, cy + Math.sin(ang) * rad * 0.78);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.ellipse(cx, cy, bw * 0.62, bh * 0.52, -0.22, 0.2, Math.PI * 1.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, bw * 0.62, bh * 0.52, -0.22, Math.PI * 1.2, Math.PI * 2.05);
    ctx.stroke();
  }
  const aura = ctx.createRadialGradient(cx, cy, 4, cx, cy, rad * 1.15);
  aura.addColorStop(0, `rgba(245, 200, 107, ${0.11 * alpha})`);
  aura.addColorStop(0.6, `rgba(140, 192, 255, ${0.04 * alpha})`);
  aura.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 1.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawGlowLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  glowColor: string,
  width = 2.1,
  alpha = 1,
  dashed = false
): void {
  ctx.save();
  ctx.lineCap = 'round';
  if (dashed) ctx.setLineDash([5, 6]);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = glowColor;
  ctx.lineWidth = width * 3.8;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

export function drawStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  brightness: number,
  tint: Rgb,
  highlightMode: HighlightMode = null,
  time = 0
): void {
  const glowR = r * (highlightMode === 'gold' ? 6.2 : highlightMode ? 5.2 : 4.2);
  const g = ctx.createRadialGradient(x, y, 0, x, y, glowR);
  if (highlightMode === 'gold') {
    g.addColorStop(0, `rgba(255, 232, 165, ${0.95 * brightness})`);
    g.addColorStop(0.32, `rgba(245, 200, 107, ${0.42 * brightness})`);
    g.addColorStop(1, 'rgba(245, 200, 107, 0)');
  } else {
    g.addColorStop(0, `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${0.85 * brightness})`);
    g.addColorStop(0.32, `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${0.26 * brightness})`);
    g.addColorStop(1, `rgba(${tint.r}, ${tint.g}, ${tint.b}, 0)`);
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, glowR, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle =
    highlightMode === 'gold'
      ? `rgba(255, 244, 210, ${Math.min(1, brightness + 0.15)})`
      : `rgba(255, 255, 255, ${Math.min(1, brightness + 0.1)})`;
  ctx.beginPath();
  ctx.arc(x, y, r * (highlightMode ? 1.15 : 0.92), 0, Math.PI * 2);
  ctx.fill();
  if (r > 3.6 || highlightMode === 'gold') {
    ctx.save();
    ctx.strokeStyle =
      highlightMode === 'gold' ? `rgba(255, 224, 146, ${0.42 * brightness})` : `rgba(220, 238, 255, ${0.26 * brightness})`;
    ctx.lineWidth = 0.9;
    const spike = r * 2.5;
    ctx.beginPath();
    ctx.moveTo(x - spike, y);
    ctx.lineTo(x + spike, y);
    ctx.moveTo(x, y - spike);
    ctx.lineTo(x, y + spike);
    ctx.stroke();
    ctx.restore();
  }
  if (highlightMode === 'hint') {
    const pulse = prefersReducedMotion ? 0.5 : Math.sin(time * 3.4) * 0.5 + 0.5;
    ctx.save();
    ctx.strokeStyle = `rgba(245, 200, 107, ${0.45 + pulse * 0.5})`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, y, 10 + pulse * 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

export function paintBackground(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, parallax: { x: number; y: number }): void {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, '#09152c');
  bgGrad.addColorStop(0.55, '#050c1c');
  bgGrad.addColorStop(1, '#02050d');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);
  const driftX = prefersReducedMotion ? 0 : Math.sin(t * 0.07) * 28 + parallax.x * 0.35;
  const driftY = prefersReducedMotion ? 0 : Math.cos(t * 0.05) * 20 + parallax.y * 0.35;
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.drawImage(nebulaCanvas, driftX - 40, driftY - 40, w + 80, h + 80);
  ctx.restore();
}

function ring(ctx: CanvasRenderingContext2D, p: Pt, r: number, color: string, width: number, dash: number[] = []): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export function renderMainSky(ctx: CanvasRenderingContext2D, proj: SkyProjector, v: SkyView, now: number): void {
  const { w, h, dpr } = proj.rect;
  if (w < 10 || h < 10) return;
  const t = now * 0.001;
  if (!prefersReducedMotion) {
    v.parallax.x += (v.parallax.tx - v.parallax.x) * 0.07;
    v.parallax.y += (v.parallax.ty - v.parallax.y) * 0.07;
  }
  const solvedWon = v.isSolve && v.status === 'won';
  const solvedLost = v.isSolve && v.status === 'lost';
  if (solvedWon && v.solveAnim < 1) v.solveAnim = prefersReducedMotion ? 1 : Math.min(1, v.solveAnim + 0.018);
  const at = (s: StarLike, f = 1) => proj.toScreen(s.x, s.y, v.parallax, f);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  paintBackground(ctx, w, h, t, v.parallax);
  for (const d of v.sky.dust) {
    const tw = prefersReducedMotion ? 1 : 0.72 + 0.28 * Math.sin(t * d.speed + d.phase);
    const dx = d.x * w + (prefersReducedMotion ? 0 : v.parallax.x * 0.25);
    const dy = d.y * h + (prefersReducedMotion ? 0 : v.parallax.y * 0.25);
    ctx.fillStyle = `rgba(205, 224, 255, ${d.a * tw})`;
    ctx.beginPath();
    ctx.arc(dx, dy, d.r, 0, Math.PI * 2);
    ctx.fill();
  }
  const starsById: Record<string, Star> = {};
  for (const s of v.sky.stars) starsById[s.id] = s;
  const answer = v.answer ?? [];

  if (solvedWon && v.solveAnim > 0) {
    drawConstellationArt(ctx, starsById, answer, v.motif || 'generic', v.solveAnim, (nx, ny) => proj.toScreen(nx, ny, v.parallax, 1));
    if (!prefersReducedMotion && v.solveAnim < 0.99) {
      let cx = 0,
        cy = 0,
        cnt = 0;
      const used = new Set<number>();
      for (const k of answer) {
        for (const id of parseEdge(k)) {
          const s = starsById[id];
          if (!used.has(id) && s) {
            used.add(id);
            const p = at(s);
            cx += p.x;
            cy += p.y;
            cnt++;
          }
        }
      }
      if (cnt > 0) {
        ring(ctx, { x: cx / cnt, y: cy / cnt }, 24 + v.solveAnim * proj.rect.size * 0.45, `rgba(245, 200, 107, ${(1 - v.solveAnim) * 0.55})`, 2);
      }
    }
  }
  if (solvedLost) {
    const playerSet = new Set(v.edges);
    for (const k of answer) {
      const [a, b] = parseEdge(k);
      const sa = starsById[a],
        sb = starsById[b];
      if (!sa || !sb) continue;
      const p1 = at(sa);
      const p2 = at(sb);
      const matched = playerSet.has(k);
      drawGlowLine(
        ctx,
        p1.x,
        p1.y,
        p2.x,
        p2.y,
        matched ? '#f5c86b' : 'rgba(245, 200, 107, 0.72)',
        matched ? 'rgba(245, 200, 107, 0.28)' : 'rgba(245, 200, 107, 0.14)',
        matched ? 2.4 : 1.8,
        1,
        !matched
      );
    }
  }
  const playing = v.isSolve && v.status === 'playing';
  const ghost = (k: string, color: string, glow: string, width: number, alpha: number) => {
    const [a, b] = parseEdge(k);
    const sa = starsById[a], sb = starsById[b];
    if (!sa || !sb) return;
    const p1 = at(sa), p2 = at(sb);
    drawGlowLine(ctx, p1.x, p1.y, p2.x, p2.y, color, glow, width, alpha, true);
  };
  if (playing && v.outline) for (const k of v.outline) ghost(k, 'rgba(245, 200, 107, 0.55)', 'rgba(245, 200, 107, 0.08)', 1.4, 0.75);
  if (playing && v.hintEdge && !v.edges.includes(v.hintEdge)) {
    const pulse = prefersReducedMotion ? 1 : 0.7 + 0.3 * Math.sin(t * 3.2);
    ghost(v.hintEdge, '#f5c86b', 'rgba(245, 200, 107, 0.22)', 2, pulse);
  }
  if (playing && v.demo) {
    // Ghost demo move on two real stars: rings on both, a line drawing itself from star 1 to star 2, a moving fingertip.
    const sa = starsById[v.demo[0]], sb = starsById[v.demo[1]];
    if (sa && sb) {
      const p1 = at(sa), p2 = at(sb);
      const cyc = prefersReducedMotion ? 0.75 : (t % 2.6) / 2.6;
      const grow = Math.max(0, Math.min(1, (cyc - 0.2) / 0.45));
      ring(ctx, p1, 15, 'rgba(245, 200, 107, 0.9)', 2, [4, 3]);
      ring(ctx, p2, 15, 'rgba(245, 200, 107, 0.9)', 2, [4, 3]);
      if (grow > 0) drawGlowLine(ctx, p1.x, p1.y, p1.x + (p2.x - p1.x) * grow, p1.y + (p2.y - p1.y) * grow, '#ffe094', 'rgba(245, 200, 107, 0.25)', 2.2, 0.9, true);
      const fx = p1.x + (p2.x - p1.x) * grow, fy = p1.y + (p2.y - p1.y) * grow;
      const press = cyc < 0.2 || (cyc > 0.65 && cyc < 0.85);
      ctx.save();
      ctx.fillStyle = `rgba(238, 244, 255, ${cyc > 0.9 ? 0.2 : 0.85})`;
      ctx.beginPath();
      ctx.arc(fx + 9, fy + 11, press ? 7 : 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '700 12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffe094';
      ctx.fillText('1', p1.x, p1.y - 25);
      ctx.fillText('2', p2.x, p2.y - 25);
      ctx.restore();
    }
  }
  const targetSet = new Set(answer);
  for (const k of v.edges) {
    const [a, b] = parseEdge(k);
    const sa = starsById[a],
      sb = starsById[b];
    if (!sa || !sb) continue;
    if (solvedLost && targetSet.has(k)) continue;
    const p1 = at(sa);
    const p2 = at(sb);
    const isHovered = v.hoveredEdgeKey === k && (!v.isSolve || v.status === 'playing');
    let strokeColor = '#b8dcff';
    let glowColor = 'rgba(154, 208, 255, 0.24)';
    let lw = 2.1;
    if (solvedWon) {
      strokeColor = '#f5c86b';
      glowColor = 'rgba(245, 200, 107, 0.34)';
      lw = 2.5;
    } else if (solvedLost) {
      strokeColor = 'rgba(255, 128, 139, 0.42)';
      glowColor = 'rgba(255, 128, 139, 0.10)';
      lw = 1.6;
    } else if (isHovered) {
      strokeColor = '#ffd0d4';
      glowColor = 'rgba(255, 128, 139, 0.26)';
      lw = 2.4;
    } else if (playing && v.known?.has(k)) {
      // Confirmed by a past check: stays gold so nobody has to undo everything after a miss.
      strokeColor = '#f5c86b';
      glowColor = 'rgba(245, 200, 107, 0.3)';
      lw = 2.4;
    }
    const born = v.edgeBorn?.get(k);
    const age = born === undefined || prefersReducedMotion ? Infinity : now - born;
    const grow = Math.min(1, age / DRAW_IN_MS);
    const ex = p1.x + (p2.x - p1.x) * grow;
    const ey = p1.y + (p2.y - p1.y) * grow;
    drawGlowLine(ctx, p1.x, p1.y, ex, ey, strokeColor, glowColor, lw, 1, false);
    if (age < DRAW_IN_MS + RIPPLE_MS && grow >= 1) {
      const r = (age - DRAW_IN_MS) / RIPPLE_MS;
      ring(ctx, p2, 6 + r * 22, `rgba(184, 220, 255, ${(1 - r) * 0.5})`, 1.4);
    }
  }
  if (v.checkPulseAt !== undefined && !prefersReducedMotion) {
    const r = (now - v.checkPulseAt) / 700;
    if (r >= 0 && r < 1) {
      const pulseColor = solvedWon ? '245, 200, 107' : solvedLost ? '255, 128, 139' : '184, 220, 255';
      ctx.save();
      ctx.strokeStyle = `rgba(${pulseColor}, ${(1 - r) * 0.35})`;
      ctx.lineWidth = 3 + (1 - r) * 5;
      ctx.strokeRect(proj.rect.ox + 2, proj.rect.oy + 2, proj.rect.size - 4, proj.rect.size - 4);
      ctx.restore();
    }
  }
  const sel = v.selectedStarId !== null ? starsById[v.selectedStarId] : undefined;
  if (sel && (!v.isSolve || v.status === 'playing')) {
    const p0 = at(sel);
    let targetPt: Pt | null = null;
    const hov = v.hoveredStarId !== null && v.hoveredStarId !== v.selectedStarId ? starsById[v.hoveredStarId] : undefined;
    const foc = v.focusedStarId !== null && v.focusedStarId !== v.selectedStarId ? starsById[v.focusedStarId] : undefined;
    if (hov) targetPt = at(hov);
    else if (v.pointerNorm.active) targetPt = proj.toScreen(v.pointerNorm.x, v.pointerNorm.y, v.parallax, 0);
    else if (foc) targetPt = at(foc);
    if (targetPt) {
      drawGlowLine(ctx, p0.x, p0.y, targetPt.x, targetPt.y, 'rgba(184, 220, 255, 0.7)', 'rgba(184, 220, 255, 0.14)', 1.5, 0.9, true);
    }
  }
  const goldStarSet = new Set<number>();
  if (solvedWon || solvedLost) {
    for (const k of answer) for (const id of parseEdge(k)) goldStarSet.add(id);
  }
  for (const s of v.sky.stars) {
    const p = at(s);
    const twinkle = prefersReducedMotion ? 1 : 0.78 + 0.22 * Math.sin(t * s.twinkleSpeed + s.twinklePhase);
    let mode: HighlightMode = null;
    if (goldStarSet.has(s.id)) mode = 'gold';
    else if (v.isSolve && v.status === 'playing' && v.hintStarId === s.id) mode = 'hint';
    drawStar(ctx, p.x, p.y, s.radius, s.brightness * twinkle, s.tint, mode, t);
    if (v.selectedStarId === s.id) ring(ctx, p, 13, '#f5c86b', 2);
    else if (v.hoveredStarId === s.id) ring(ctx, p, 12, 'rgba(184, 220, 255, 0.72)', 1.5);
    if (v.focusedStarId === s.id && v.canvasFocused) ring(ctx, p, 17, '#f5c86b', 2, [4, 3]);
  }
  ctx.restore();
}

/** Small static preview of a constellation (vote cards, result card, atlas thumbnails). */
export function drawMiniConstellation(
  canvas: HTMLCanvasElement,
  stars: Record<string, StarLike & Partial<MiniStar>>,
  edges: string[],
  opts: { gold?: boolean; motif?: string; background?: boolean; allStars?: Star[] } = {}
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect();
  const cw = Math.max(40, rect.width || canvas.width);
  const ch = Math.max(40, rect.height || canvas.height);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  paintBackground(ctx, cw, ch, 0, { x: 0, y: 0 });
  const used = new Set<number>();
  for (const k of edges) for (const id of parseEdge(k)) used.add(id);
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const id of used) {
    const s = stars[id];
    if (!s) continue;
    minX = Math.min(minX, s.x);
    maxX = Math.max(maxX, s.x);
    minY = Math.min(minY, s.y);
    maxY = Math.max(maxY, s.y);
  }
  if (!isFinite(minX)) {
    // No lines (feed splash, empty preview): frame the whole sky instead of drawing nothing.
    if (!opts.allStars) return;
    minX = minY = 0;
    maxX = maxY = 1;
  }
  const pad = 22;
  const span = Math.max(0.08, maxX - minX, maxY - minY);
  const scale = (Math.min(cw, ch) - pad * 2) / span;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const project = (x: number, y: number): Pt => ({ x: cw / 2 + (x - cx) * scale, y: ch / 2 + (y - cy) * scale });
  if (opts.allStars) {
    for (const s of opts.allStars) {
      if (used.has(s.id)) continue;
      const p = project(s.x, s.y);
      if (p.x < -10 || p.y < -10 || p.x > cw + 10 || p.y > ch + 10) continue;
      drawStar(ctx, p.x, p.y, s.radius * 0.7, s.brightness * 0.45, s.tint, null, 0);
    }
  }
  if (opts.gold) drawConstellationArt(ctx, stars, edges, opts.motif || 'generic', 0.9, project);
  for (const k of edges) {
    const [a, b] = parseEdge(k);
    const sa = stars[a],
      sb = stars[b];
    if (!sa || !sb) continue;
    const p1 = project(sa.x, sa.y);
    const p2 = project(sb.x, sb.y);
    if (opts.gold) drawGlowLine(ctx, p1.x, p1.y, p2.x, p2.y, '#f5c86b', 'rgba(245, 200, 107, 0.34)', 2.2);
    else drawGlowLine(ctx, p1.x, p1.y, p2.x, p2.y, '#b8dcff', 'rgba(154, 208, 255, 0.24)', 2);
  }
  for (const id of used) {
    const s = stars[id];
    if (!s) continue;
    const p = project(s.x, s.y);
    const tint = { r: 232, g: 242, b: 255 };
    drawStar(ctx, p.x, p.y, Math.max(2.2, (s.radius ?? 3) * 0.9), s.brightness ?? 0.9, tint, opts.gold ? 'gold' : null, 0);
  }
}
