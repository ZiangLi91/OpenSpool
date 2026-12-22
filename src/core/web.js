// 柱子式腹板：在环形腹板上开 n 个带圆角的窗口，剩下 n 根等宽的径向柱子。
// 平面坐标 (x, y)，第一根柱子的中线在 x 轴上。
import { arc, line, quad } from './contour.js';

const corner = (R, h) => [Math.sqrt(R * R - h * h), h];

/**
 * 内外半径 ri、ro 之间留 n 根宽 w 的柱子，窗口四角圆角 rc。
 * 柱子在轮毂处挤在一起时，窗口内缘自动外移。放不下返回 null。
 */
export function roundedWindow(ri, ro, n, w, rc) {
  if (!(n >= 2) || !(w > 0) || ro - ri < 1) return null;
  const s = Math.sin(Math.PI / n);
  for (let r = Math.min(rc, (ro - ri) / 2 - 0.05); r >= 0.1; r -= 0.05) {
    const h = w / 2 + r, ra = Math.max(ri, h / s - r + 1e-6);
    if (ro - ra >= 2 * r + 0.3 && h < (ro - r) * s) return { n, w, rc: r, ra, rb: ro };
  }
  return null;
}

/** 第一个窗口（第 0 和第 1 根柱子之间）的轮廓，逆时针。off 为向内偏移量（刀具半径）。 */
export function windowContour({ n, w, rc, ra, rb }, off = 0) {
  const r = Math.max(rc - off, 1e-6), h = w / 2 + off + r, A = ra + off, B = rb - off, sector = 2 * Math.PI / n;
  if (A + r >= B - r || h >= (A + r)) return null;
  const pi = corner(A + r, h), po = corner(B - r, h), ti = Math.atan2(pi[1], pi[0]), to = Math.atan2(po[1], po[0]);
  if (ti > sector / 2 || pi[0] >= po[0]) return null;
  const spin = (p, sgn) => { // 镜像到第 1 根柱子一侧
    if (sgn > 0) return p;
    const c = Math.cos(sector), s = Math.sin(sector);
    return [p[0] * c + p[1] * s, p[0] * s - p[1] * c];
  };
  const y0 = w / 2 + off, qi = spin(pi, -1), qo = spin(po, -1);
  return [
    line([pi[0], y0], [po[0], y0]),
    arc(po[0], po[1], r, -Math.PI / 2, to),
    arc(0, 0, B, to, sector - to),
    arc(qo[0], qo[1], r, sector - to, sector + Math.PI / 2),
    line(spin([po[0], y0], -1), spin([pi[0], y0], -1)),
    arc(qi[0], qi[1], r, sector + Math.PI / 2, sector - ti + Math.PI),
    arc(0, 0, A, sector - ti, ti),
    arc(pi[0], pi[1], r, ti + Math.PI, 3 * Math.PI / 2),
  ];
}

/** 一个窗口的面积和 ∫(x²+y²)dA。 */
export function windowMoments(win) {
  let A = 0, I = 0;
  for (const s of windowContour(win)) {
    const at = s.type === 'line'
      ? t => [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t, s.b[0] - s.a[0], s.b[1] - s.a[1]]
      : t => { const q = s.a0 + (s.a1 - s.a0) * t, d = s.a1 - s.a0; return [s.cz + s.R * Math.cos(q), s.cr + s.R * Math.sin(q), -s.R * Math.sin(q) * d, s.R * Math.cos(q) * d]; };
    A += quad(t => { const [x, , , dy] = at(t); return x * dy; }, 0, 1);
    I += quad(t => { const [x, y, dx, dy] = at(t); return x ** 3 / 3 * dy - y ** 3 / 3 * dx; }, 0, 1);
  }
  return { A, I };
}

/** 点（半径 r，角度 phi）是否在窗口里。与着色器里的写法一致。 */
export function inWindow({ n, w, rc, ra, rb }, r, phi) {
  if (r <= ra || r >= rb) return false;
  const s = 2 * Math.PI / n, d = phi - Math.round(phi / s) * s;
  const x = r * Math.cos(d), y = Math.abs(r * Math.sin(d));
  if (x <= 0) return false;
  const h = w / 2 + rc, A = ra + rc, B = rb - rc;
  const q = Math.min(B, Math.max(A, r)) / r;
  let dist = Infinity;
  if (y * q >= h) dist = Math.abs(r - r * q);
  const m = Math.hypot(x, h);
  if (y < h && m >= A && m <= B) dist = Math.min(dist, h - y);
  for (const R of [A, B]) { const c = corner(R, h); dist = Math.min(dist, Math.hypot(x - c[0], y - c[1])); }
  return dist < rc;
}
