// 线杯的载荷、约束和应力结果。单位 N、mm、MPa。
import { MATERIALS } from '../core/spool.js';
import { inWindow } from '../core/web.js';
import { meshSection } from './mesh.js';
import { createModel, wedgeShape } from './solve.js';

/** 默认载荷都是假设值。 */
export const LOADS = { windTension: 3, keep: 0.3, sidePressure: 0.3, pull: 50, rpm: 0 };

const gcd = (a, b) => b ? gcd(b, a % b) : a;
const FLOOR = 'rootL>rootR';

/** 点是否落在孔或窗口里（θ 为全周角度）。 */
export function inHole(g, z, r, f) {
  const h = g.holes, w = g.web;
  if (h.n && r > g.Ri - 0.05) for (const row of h.rows) {
    const dz = z - row.z;
    if (Math.abs(dz) >= h.a) continue;
    const s = 2 * Math.PI / h.n, d = f - row.phase, a = d - Math.round(d / s) * s, y = r * Math.sin(a);
    if (Math.cos(a) > 0 && y * y + dz * dz < h.a * h.a) return true;
  }
  if (w.n && z > g.w0 - 1e-6 && z < g.w1 + 1e-6 && r < g.Ri - 0.02) {
    if (w.style === 'posts') return inWindow(w, r, f);
    const s = 2 * Math.PI / w.n, a = f - Math.round(f / s) * s;
    return Math.hypot(r * Math.cos(a) - w.r, r * Math.sin(a)) < w.a;
  }
  return false;
}

/** 作用在槽底 r 处的绕线压力：线的环向张力均匀分布时，由平衡得 p(r) = s (rFill/r − 1)。 */
export function windingPressure(r, loads) {
  const p = r.params, s = loads.keep * loads.windTension * p.packing / (Math.PI * p.lineD ** 2 / 4);
  return q => q < r.geom.rFill ? s * (r.geom.rFill / q - 1) : 0;
}

export function simulate(r, loadInput = {}, { quality = 1, progress = () => {} } = {}) {
  const loads = { ...LOADS, ...loadInput }, p = r.params, g = r.geom, mat = MATERIALS[p.material];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v)) / quality;
  const shell = clamp(1.25 * Math.min(p.tWall, p.tFlange), 0.55, 1.2), webH = clamp(1.25 * p.tWeb, 0.55, 1.2);
  const size = s => /web/.test(s.tag) && !/back/.test(s.tag) ? webH : /hub|bore/.test(s.tag) ? 1.3 / quality : shell;
  const mesh = meshSection(g.segments, size);

  const nb = g.holes.n, nw = g.web.n, turns = nb && nw ? gcd(nb, nw) : nb || nw || 12;
  const Phi = Math.PI / turns;
  let dh = 1.3;
  if (nb) dh = Math.min(dh, g.holes.a * 0.55);
  if (nw) dh = Math.min(dh, (g.web.style === 'posts' ? p.postW * 0.45 : g.web.a * 0.5) * g.Rb / g.web.r);
  dh = Math.max(dh, 0.6) / quality;
  const layers = Math.max(3, Math.min(Math.round(64 * quality), Math.ceil(Phi * g.Rb / dh)));

  const holesOn = nb || nw, zs = mesh.P.map(q => q[0]), rs = mesh.P.map(q => q[1]);
  const box = mesh.tris.map(T => [Math.min(...T.map(i => zs[i])), Math.max(...T.map(i => zs[i])), Math.min(...T.map(i => rs[i])), Math.max(...T.map(i => rs[i]))]);
  const w = g.web, wa = w.style === 'posts' ? w.ra : w.r - w.a, wb = w.style === 'posts' ? w.rb : w.r + w.a;
  const cutTri = t => {
    const [z0, z1, r0, r1] = box[t];
    if (nb && r1 > g.Ri - 0.01 && g.holes.rows.some(q => z1 > q.z - g.holes.a && z0 < q.z + g.holes.a)) return true;
    return !!nw && z1 > g.w0 && z0 < g.w1 && r1 > wa && r0 < wb && r0 < g.Ri - 0.02;
  };
  progress(0.02, '生成网格');
  const model = createModel({ mesh, layers, Phi, E: mat.E, nu: mat.nu, cutTri, solid: holesOn ? (z, q, f) => !inHole(g, z, q, f) : null });

  // 线跨过孔时，孔上的压力由孔边承担：同一圈剩余材料上的压力相应放大
  const open = z => { let c = 0; if (nb) for (const q of g.holes.rows) { const d = g.holes.a ** 2 - (z - q.z) ** 2; if (d > 0) c += nb * 2 * Math.sqrt(d) / (2 * Math.PI * g.Rb); } return Math.min(0.85, c); };
  const press = windingPressure(r, loads);
  const groove = new Set(['rimLi>rootL', 'rootL', FLOOR, 'rootR', 'rootR>rimRi', 'rimLi', 'rimRi']);
  const traction = { tags: groove, at(z, q, nz, nr, f) {
    if (q >= g.rFill) return null;
    let k = 1;
    if (q < g.Rb + 1e-6) { if (inHole(g, z, g.Rb, f)) return null; k = 1 / (1 - open(z)); }
    const v = -press(q) * (nr * nr + loads.sidePressure * nz * nz) * k;
    return [v * nr, 0, v * nz];
  } };
  const om = loads.rpm * Math.PI / 30, rho = mat.rho * 1e-9; // t/mm³
  const fixed = (z, q) => q < g.Rs + 1e-6 ? [1, 1, 1] : null;
  progress(0.1, '求解绕线压力');
  const fs = model.load({ traction, body: om ? q => rho * om * om * q : null });
  const a = model.solve(fs, true, fixed, v => progress(0.1 + 0.4 * v, '求解绕线压力'));

  // 拉力 F 产生的扭矩 F·rFill，均匀作用在槽底，由轴孔承受
  const twist = { tags: new Set([FLOOR]), at: (z, q, nz, nr, f) => inHole(g, z, g.Rb, f) ? null : [0, 1, 0] };
  let b = null;
  if (loads.pull > 0) {
    const ft = model.load({ traction: twist });
    let torque = 0;
    for (let k = 0; k <= layers; k++) for (let i = 0; i < model.plane; i++) { const n = k * model.plane + i; if (n < model.nn) torque += ft[3 * n + 1] * mesh.P[i < model.ns ? i : i - model.ns][1]; }
    const want = loads.pull * g.rFill / (2 * turns), scale = want / torque;
    for (let i = 0; i < ft.length; i++) ft[i] *= scale;
    b = model.solve(ft, false, fixed, v => progress(0.5 + 0.4 * v, '求解拉力扭矩'));
  }
  progress(0.92, '计算应力');
  let uMax = 0;
  for (let i = 0; i < model.nn; i++) if (model.used[i]) for (const sgn of b ? [1, -1] : [0]) uMax = Math.max(uMax, Math.hypot(...[0, 1, 2].map(j => a.x[3 * i + j] + (b ? sgn * b.x[3 * i + j] : 0))));
  return {
    loads, turns, Phi, layers, plane: model.plane, ns: model.ns, P: mesh.P, tris: mesh.tris,
    S: model.stress(a.x), T: b ? model.stress(b.x) : null, uMax, pressure: press(g.Rb), yield: mat.yield,
    info: { dof: model.ndof, iterations: [a.iterations, b?.iterations ?? 0], cut: model.cutCount, tris: mesh.tris.length },
  };
}

/** 应力查询：返回函数 (z, r, φ) → von Mises 应力。截面位置重复时用 locate 的结果更快。 */
export function stressField(sim) {
  const { P, tris, layers, plane, ns, Phi, S, T } = sim;
  const N = new Float64Array(15), d = new Float64Array(15), v = new Float64Array(6);
  const locate = (z, r) => {
    let best = null, score = -Infinity;
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t].map(i => P[i]), D = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const l1 = ((z - a[0]) * (c[1] - a[1]) - (r - a[1]) * (c[0] - a[0])) / D, l2 = ((b[0] - a[0]) * (r - a[1]) - (b[1] - a[1]) * (z - a[0])) / D;
      const m = Math.min(l1, l2, 1 - l1 - l2);
      if (m > score) { score = m; best = [t, l1, l2]; if (m >= 0) break; }
    }
    let [t, l1, l2] = best; // 曲边外侧的点夹回三角形内
    l1 = Math.max(0, l1); l2 = Math.max(0, l2); const s = Math.max(1, l1 + l2);
    return [t, l1 / s, l2 / s];
  };
  const at = ([t, l1, l2], phi) => {
    let f = ((phi % (2 * Phi)) + 2 * Phi) % (2 * Phi), flip = 1;
    if (f > Phi) { f = 2 * Phi - f; flip = -1; }
    const u = f / Phi * layers, k = Math.min(layers - 1, Math.floor(u)), q = 2 * (u - k) - 1, tri = tris[t];
    wedgeShape(l1, l2, q, N, d, d, d);
    v.fill(0);
    for (let i = 0; i < 15; i++) {
      const n = 6 * (i < 6 ? k * plane + tri[i] : i < 12 ? (k + 1) * plane + tri[i - 6] : k * plane + ns + tri[i - 12]);
      for (let j = 0; j < 6; j++) { const odd = j === 3 || j === 4; v[j] += N[i] * ((odd ? flip : 1) * S[n + j] + (T ? (odd ? 1 : flip) * T[n + j] : 0)); }
    }
    return Math.sqrt(0.5 * ((v[0] - v[1]) ** 2 + (v[1] - v[2]) ** 2 + (v[2] - v[0]) ** 2) + 3 * (v[3] ** 2 + v[4] ** 2 + v[5] ** 2));
  };
  return { locate, at };
}
