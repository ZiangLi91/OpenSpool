// 平面轮廓：坐标为 (z 轴向, r 径向)，单位 mm。轮廓由直线和圆弧首尾相接，
// 走向为“上边向右”，这样绕 z 轴旋转后的体积积分为正。

// 16 点 Gauss-Legendre 求积
const GX = [0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
  0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499];
const GW = [0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767,
  0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];

export function quad(f, a, b) {
  const c = (a + b) / 2, h = (b - a) / 2;
  let s = 0;
  for (let i = 0; i < 8; i++) s += GW[i] * (f(c - h * GX[i]) + f(c + h * GX[i]));
  return s * h;
}

export const line = (a, b) => ({ type: 'line', a, b });

/** 圆弧：圆心 (cz, cr)，半径 R，角度从 a0 到 a1（带方向）。 */
export function arc(cz, cr, R, a0, a1) {
  const at = t => [cz + R * Math.cos(t), cr + R * Math.sin(t)];
  return { type: 'arc', cz, cr, R, a0, a1, a: at(a0), b: at(a1) };
}

const cornerInfo = (P, Q, S) => {
  const u = [Q[0] - P[0], Q[1] - P[1]], v = [S[0] - P[0], S[1] - P[1]];
  const lu = Math.hypot(...u), lv = Math.hypot(...v);
  u[0] /= lu; u[1] /= lu; v[0] /= lv; v[1] /= lv;
  const half = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]))) / 2;
  return { u, v, half };
};

/**
 * 给闭合折线的各个角倒圆。
 * vertices: [{p:[z,r], R, id}]。R 放不下时缩小到能放下为止。
 * 返回 {segments, corners}；corners[id] = {R, T, from, to, arc}，R 为实际采用值。
 */
export function filletPolygon(vertices) {
  const n = vertices.length;
  const info = vertices.map((v, i) =>
    cornerInfo(v.p, vertices[(i + n - 1) % n].p, vertices[(i + 1) % n].p));
  const R = vertices.map(v => Math.max(0, v.R || 0));
  const T = i => R[i] / Math.tan(info[i].half);
  // 每条边上两个切线长之和不能超过边长：先缩较大的圆角。
  // 各边都按原始半径同时求限值，所以结果与遍历顺序无关，左右对称的输入保持对称。
  const limit = vertices.map((_, i) => T(i));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, P = vertices[i].p, Q = vertices[j].p;
    const len = Math.hypot(P[0] - Q[0], P[1] - Q[1]) * 0.999, ti = T(i), tj = T(j);
    if (ti + tj <= len) continue;
    const allow = (own, other) => own >= other ? Math.max(len - other, len / 2) : Math.min(own, len / 2);
    limit[i] = Math.min(limit[i], allow(ti, tj));
    limit[j] = Math.min(limit[j], allow(tj, ti));
  }
  limit.forEach((t, i) => { R[i] = Math.min(R[i], t * Math.tan(info[i].half)); });
  const corners = {}, list = [];
  for (let i = 0; i < n; i++) {
    const { u, v, half } = info[i], P = vertices[i].p, t = T(i);
    const from = [P[0] + u[0] * t, P[1] + u[1] * t], to = [P[0] + v[0] * t, P[1] + v[1] * t];
    const c = { R: R[i], T: t, from, to, arc: null };
    if (R[i] > 1e-9) {
      const bis = [u[0] + v[0], u[1] + v[1]], bl = Math.hypot(...bis), d = R[i] / Math.sin(half);
      const cz = P[0] + bis[0] / bl * d, cr = P[1] + bis[1] / bl * d;
      const a0 = Math.atan2(from[1] - cr, from[0] - cz);
      let da = Math.atan2(to[1] - cr, to[0] - cz) - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      c.arc = arc(cz, cr, R[i], a0, a0 + da);
    }
    list.push(c);
    corners[vertices[i].id] = c;
  }
  // tag 标明每段来自哪个角（'rootL'）或哪条边（'rootL>rootR'），供应力计算和加工使用
  const segments = [];
  for (let i = 0; i < n; i++) {
    const id = vertices[i].id, next = vertices[(i + 1) % n].id;
    if (list[i].arc) segments.push({ ...list[i].arc, tag: id });
    segments.push({ ...line(list[i].to, list[(i + 1) % n].from), tag: `${id}>${next}` });
  }
  return { segments, corners };
}

/** 沿一段轮廓积分 g(z, r) dz。 */
function alongZ(seg, g) {
  if (seg.type === 'line') {
    const [z0, r0] = seg.a, [z1, r1] = seg.b, dz = z1 - z0, dr = r1 - r0;
    return dz === 0 ? 0 : quad(t => g(z0 + dz * t, r0 + dr * t) * dz, 0, 1);
  }
  const { cz, cr, R, a0, a1 } = seg;
  return quad(t => g(cz + R * Math.cos(t), cr + R * Math.sin(t)) * -R * Math.sin(t), a0, a1);
}

/**
 * 轮廓绕 z 轴旋转一周的体积积分（Green 定理）。
 * V = ∫dV (mm³)；I = ∫r²dV (mm⁵)；Sz = ∫z dV (mm⁴)。
 */
export function revolve(segments) {
  let V = 0, I = 0, Sz = 0;
  for (const s of segments) {
    V += alongZ(s, (z, r) => r * r);
    I += alongZ(s, (z, r) => r ** 4);
    Sz += alongZ(s, (z, r) => z * r * r);
  }
  return { V: Math.PI * V, I: Math.PI / 2 * I, Sz: Math.PI * Sz };
}

/** 采样成带外法线的点列，每段单独成组，便于绘制。 */
export function sample(segments, arcStep = 0.12) {
  return segments.map(s => {
    if (s.type === 'line') {
      const dz = s.b[0] - s.a[0], dr = s.b[1] - s.a[1], l = Math.hypot(dz, dr) || 1;
      const n = [-dr / l, dz / l];
      return [{ p: s.a, n }, { p: s.b, n }];
    }
    const k = Math.max(2, Math.ceil(Math.abs(s.a1 - s.a0) / arcStep)), sign = s.a1 > s.a0 ? -1 : 1;
    return Array.from({ length: k + 1 }, (_, i) => {
      const t = s.a0 + (s.a1 - s.a0) * i / k, c = Math.cos(t), q = Math.sin(t);
      return { p: [s.cz + s.R * c, s.cr + s.R * q], n: [sign * c, sign * q] };
    });
  });
}

/** 轮廓是否自相交（按折线近似检查所有不相邻的线段）。 */
export function selfIntersects(segments) {
  const P = sample(segments, 0.15).flatMap(g => g.map(q => q.p))
    .filter((p, i, a) => !i || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-7);
  if (Math.hypot(P[0][0] - P.at(-1)[0], P[0][1] - P.at(-1)[1]) < 1e-7) P.pop();
  const n = P.length, side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = P[i], b = P[i + 1], c = P[j], d = P[(j + 1) % n];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  }
  return false;
}
