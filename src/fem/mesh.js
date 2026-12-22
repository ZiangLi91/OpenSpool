// 截面网格：在精确轮廓上布点，用 Delaunay 细分（Ruppert 方法）得到二次三角形。
import Delaunator from 'delaunator';

const pointOn = (s, t) => s.type === 'line'
  ? [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]
  : [s.cz + s.R * Math.cos(s.a0 + (s.a1 - s.a0) * t), s.cr + s.R * Math.sin(s.a0 + (s.a1 - s.a0) * t)];

/**
 * segments：闭合轮廓；size(seg)：该段上的目标边长。
 * 返回 {P, tris:[[a,b,c,ab,bc,ca]], edges:[{n:[a,b,mid], tag}]}，P 为节点坐标 (z, r)。
 */
export function meshSection(segments, size) {
  const P = [], edges = [];
  for (const s of segments) {
    const L = s.type === 'line' ? Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) : s.R * Math.abs(s.a1 - s.a0);
    if (L < 1e-7) continue;
    const k = Math.max(1, Math.ceil(L / size(s)), s.type === 'arc' ? Math.ceil(Math.abs(s.a1 - s.a0) / 0.8) : 1);
    for (let i = 0; i < k; i++) { P.push(pointOn(s, i / k)); edges.push({ s, t0: i / k, t1: (i + 1) / k, a: P.length - 1, b: P.length }); }
  }
  edges[edges.length - 1].b = 0;

  const split = i => {
    const e = edges[i], t = (e.t0 + e.t1) / 2, k = P.push(pointOn(e.s, t)) - 1;
    edges.splice(i, 1, { ...e, t1: t, b: k }, { ...e, t0: t, a: k });
  };
  const encroached = (e, q) => { // q 在以该边为直径的圆内
    const a = P[e.a], b = P[e.b];
    return (a[0] - q[0]) * (b[0] - q[0]) + (a[1] - q[1]) * (b[1] - q[1]) < -1e-10;
  };
  const inside = (z, r) => {
    let c = false;
    for (const e of edges) { const a = P[e.a], b = P[e.b]; if ((a[1] > r) !== (b[1] > r) && z < (b[0] - a[0]) * (r - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
    return c;
  };
  let tris = [];
  for (let round = 0; round < 400; round++) {
    let dirty = false;
    for (let i = edges.length - 1; i >= 0; i--) {
      const e = edges[i];
      if (P.some((q, k) => k !== e.a && k !== e.b && encroached(e, q))) { split(i); dirty = true; }
    }
    if (P.length > 6000) throw new Error('网格过密');
    if (dirty) continue;
    const T = Delaunator.from(P).triangles;
    tris = [];
    const bad = [];
    for (let i = 0; i < T.length; i += 3) {
      const t = [T[i], T[i + 1], T[i + 2]], [a, b, c] = t.map(k => P[k]);
      if (!inside((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3)) continue;
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(area) < 1e-12) continue;
      tris.push(area > 0 ? t : [t[0], t[2], t[1]]);
      const l = [[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1]));
      const R = l[0] * l[1] * l[2] / (2 * Math.abs(area)), ratio = R / Math.min(...l);
      if (ratio > 1.35) bad.push({ a, b, c, R, ratio });
    }
    if (!bad.length) break;
    // 从最差的开始插入外心；离得远的可以同一轮插入
    bad.sort((x, y) => y.ratio - x.ratio);
    const added = [];
    for (const { a, b, c, R } of bad) {
      const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
      const A = a[0] ** 2 + a[1] ** 2, B = b[0] ** 2 + b[1] ** 2, C = c[0] ** 2 + c[1] ** 2;
      const q = [(A * (b[1] - c[1]) + B * (c[1] - a[1]) + C * (a[1] - b[1])) / d, (A * (c[0] - b[0]) + B * (a[0] - c[0]) + C * (b[0] - a[0])) / d];
      if (added.some(p => Math.hypot(p.q[0] - q[0], p.q[1] - q[1]) < 2 * Math.max(R, p.R))) continue;
      added.push({ q, R });
      const hit = edges.map((e, i) => encroached(e, q) ? i : -1).filter(i => i >= 0);
      if (hit.length) hit.reverse().forEach(split); else if (inside(...q)) P.push(q);
    }
  }
  // 中间节点：内部取中点，边界取真实曲线上的点
  const mid = new Map(), key = (a, b) => a < b ? `${a},${b}` : `${b},${a}`, corners = P.length, out = [];
  for (const e of edges) { const m = P.push(pointOn(e.s, (e.t0 + e.t1) / 2)) - 1; mid.set(key(e.a, e.b), m); out.push({ n: [e.a, e.b, m], tag: e.s.tag }); }
  const midpoint = (a, b) => {
    const k = key(a, b);
    if (!mid.has(k)) mid.set(k, P.push([(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2]) - 1);
    return mid.get(k);
  };
  return { P, corners, edges: out, tris: tris.map(([a, b, c]) => [a, b, c, midpoint(a, b), midpoint(b, c), midpoint(c, a)]) };
}
