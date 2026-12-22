// 三维线弹性有限元，柱坐标分量 (u_r, u_φ, u_z)。
// 单元：15 节点二次楔形，由截面三角形沿圆周扫掠。周向分层均匀，所以没有孔的单元刚度每层相同，只算一次。
// 孔和窗口：单元内细分积分，孔内材料刚度取极小值（有限胞元法）。
// 只算一个对称扇区 [0, Φ]：对称载荷和扭转载荷分别求解，再叠加。

const EPS_VOID = 3e-3; // 孔内刚度比例：1e-6 到 1e-2 之间结果只差约 3%，取这个值收敛快
const TRI6 = [ // 6 点三角形积分
  [0.445948490915965, 0.445948490915965, 0.111690794839005], [0.108103018168070, 0.445948490915965, 0.111690794839005], [0.445948490915965, 0.108103018168070, 0.111690794839005],
  [0.091576213509771, 0.091576213509771, 0.054975871827661], [0.816847572980459, 0.091576213509771, 0.054975871827661], [0.091576213509771, 0.816847572980459, 0.054975871827661]];
const G3 = [[-Math.sqrt(0.6), 5 / 9], [0, 8 / 9], [Math.sqrt(0.6), 5 / 9]];
const G2 = [[-1 / Math.sqrt(3), 1], [1 / Math.sqrt(3), 1]];
const EDGE = [[0, 1], [1, 2], [2, 0]];
export const NODE_L = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]];

/** 楔形单元节点顺序：底面 3 角、3 边中点，顶面 3 角、3 边中点，3 条竖边中点。 */
export function wedgeShape(l1, l2, t, N, dA, dB, dT) {
  const L = [1 - l1 - l2, l1, l2], a = [-1, 1, 0], b = [-1, 0, 1];
  for (const [o, s] of [[0, -1], [6, 1]]) {
    for (let i = 0; i < 3; i++) {
      const f = 0.5 * ((2 * L[i] - 1) * (1 + s * t) - (1 - t * t)), g = 0.5 * L[i];
      N[o + i] = L[i] * f;
      const d = f + L[i] * (1 + s * t);
      dA[o + i] = d * a[i]; dB[o + i] = d * b[i];
      dT[o + i] = g * ((2 * L[i] - 1) * s + 2 * t);
      const [p, q] = EDGE[i], h = 2 * (1 + s * t);
      N[o + 3 + i] = L[p] * L[q] * h;
      dA[o + 3 + i] = h * (a[p] * L[q] + L[p] * a[q]); dB[o + 3 + i] = h * (b[p] * L[q] + L[p] * b[q]);
      dT[o + 3 + i] = 2 * s * L[p] * L[q];
    }
  }
  for (let i = 0; i < 3; i++) { const q = 1 - t * t; N[12 + i] = L[i] * q; dA[12 + i] = a[i] * q; dB[12 + i] = b[i] * q; dT[12 + i] = -2 * t * L[i]; }
}

/**
 * mesh：meshSection 的结果；layers：周向层数；Phi：扇区角度；
 * solid(z, r, φ)：该点是否有材料（省略表示全实心）；cutTri(i)：该三角形是否可能被孔切到；
 * fixed(node 坐标 z, r) → [r, φ, z] 是否固定；
 * traction(tag, z, r, nz, nr, φ) → [t_r, t_φ, t_z] 或 null；torque 时第二组同理。
 */
export function createModel({ mesh, layers, Phi, E, nu, solid, cutTri }) {
  const { P, tris, corners } = mesh, ns = P.length, dPhi = Phi / layers;
  // 节点编号：主层 k 有全部截面节点；层间只有角节点
  const plane = ns + corners, nn = layers * plane + ns, ndof = 3 * nn;
  const node = (k, i) => k * plane + i, middle = (k, i) => k * plane + ns + i;
  const elem = (k, t, out) => { const T = tris[t]; for (let i = 0; i < 6; i++) { out[i] = node(k, T[i]); out[6 + i] = node(k + 1, T[i]); } for (let i = 0; i < 3; i++) out[12 + i] = middle(k, T[i]); };
  const lam = E * nu / ((1 + nu) * (1 - 2 * nu)), mu = E / (2 * (1 + nu)), D1 = lam + 2 * mu;
  const N = new Float64Array(15), dA = new Float64Array(15), dB = new Float64Array(15), dT = new Float64Array(15);
  const Nr = new Float64Array(15), Nz = new Float64Array(15), Np = new Float64Array(15);
  const pt = { z: 0, r: 0, J: 0 };

  const at = (T, l1, l2, t) => { // 形函数、坐标、对 z、r、φ 的导数
    wedgeShape(l1, l2, t, N, dA, dB, dT);
    let z = 0, r = 0, za = 0, zb = 0, ra = 0, rb = 0;
    const L = [1 - l1 - l2, l1, l2], a = [-1, 1, 0], b = [-1, 0, 1];
    for (let i = 0; i < 6; i++) {
      let n, na, nb;
      if (i < 3) { n = L[i] * (2 * L[i] - 1); const d = 4 * L[i] - 1; na = d * a[i]; nb = d * b[i]; }
      else { const [p, q] = EDGE[i - 3]; n = 4 * L[p] * L[q]; na = 4 * (a[p] * L[q] + L[p] * a[q]); nb = 4 * (b[p] * L[q] + L[p] * b[q]); }
      const c = P[T[i]]; z += n * c[0]; r += n * c[1]; za += na * c[0]; zb += nb * c[0]; ra += na * c[1]; rb += nb * c[1];
    }
    const J = za * rb - zb * ra;
    for (let i = 0; i < 15; i++) { Nz[i] = (dA[i] * rb - dB[i] * ra) / J; Nr[i] = (dB[i] * za - dA[i] * zb) / J; Np[i] = dT[i] * 2 / dPhi / r; }
    pt.z = z; pt.r = r; pt.J = J;
  };

  const addK = (K, w) => { // K += w BᵀDB；每节点 3 列非零很少，直接写出
    const r = pt.r;
    for (let i = 0; i < 15; i++) {
      const ri = Nr[i], zi = Nz[i], pi = Np[i], hi = N[i] / r, vi = ri - hi;
      // σ = D ε(列)：对 u_r, u_φ, u_z 三列
      const c = [
        [D1 * ri + lam * hi, lam * ri + D1 * hi, lam * (ri + hi), mu * pi, 0, mu * zi],
        [lam * pi, D1 * pi, lam * pi, mu * vi, mu * zi, 0],
        [lam * zi, lam * zi, D1 * zi, 0, mu * pi, mu * ri]];
      for (let j = 0; j <= i; j++) {
        const rj = Nr[j], zj = Nz[j], pj = Np[j], hj = N[j] / r, vj = rj - hj;
        for (let q = 0; q < 3; q++) {
          const s = c[q], o = (3 * i + q) * 45 + 3 * j;
          K[o] += w * (rj * s[0] + hj * s[1] + pj * s[3] + zj * s[5]);
          K[o + 1] += w * (pj * s[1] + vj * s[3] + zj * s[4]);
          K[o + 2] += w * (zj * s[2] + pj * s[4] + rj * s[5]);
        }
      }
    }
  };
  const mirror = K => { for (let i = 0; i < 45; i++) for (let j = 0; j < i; j++) K[j * 45 + i] = K[i * 45 + j]; return K; };

  // 切割单元的细分积分点
  const SUB = 4, cutPts = [];
  for (let i = 0; i < SUB; i++) for (let j = 0; j < SUB - i; j++) for (const up of i + j < SUB - 1 ? [1, 0] : [1]) {
    const c = up ? [i + 1 / 3, j + 1 / 3] : [i + 2 / 3, j + 2 / 3];
    for (let k = 0; k < SUB; k++) for (const [g, w] of G2) cutPts.push([c[0] / SUB, c[1] / SUB, -1 + (2 * k + 1 + g) / SUB, 0.5 / SUB ** 2 * w / SUB]);
  }

  const Ke = [], cut = new Map(), cutFlags = new Map(), frac = new Float32Array(layers * tris.length).fill(1);
  tris.forEach((T, t) => {
    const K = new Float64Array(2025);
    for (const [a, b, w] of TRI6) for (const [g, h] of G3) { at(T, a, b, g); addK(K, w * h * pt.J * pt.r * dPhi / 2); }
    Ke.push(mirror(K));
    if (!solid || !cutTri(t)) return;
    for (let k = 0; k < layers; k++) {
      let inN = 0;
      const flags = cutPts.map(([a, b, g]) => { at(T, a, b, g); const s = solid(pt.z, pt.r, (k + (g + 1) / 2) * dPhi); inN += s; return s; });
      frac[k * tris.length + t] = inN / cutPts.length;
      if (inN === cutPts.length || inN === 0) continue;
      const C = new Float64Array(2025);
      cutPts.forEach(([a, b, g, w], q) => { at(T, a, b, g); addK(C, w * pt.J * pt.r * dPhi / 2 * (flags[q] ? 1 : EPS_VOID)); });
      cut.set(k * tris.length + t, mirror(C)); cutFlags.set(k * tris.length + t, flags);
    }
  });

  const Ve = Ke.map(K => K.map(v => v * EPS_VOID));
  const e = new Int32Array(15), conn = new Int32Array(layers * tris.length * 15), mats = new Array(layers * tris.length);
  const used = new Uint8Array(nn);
  for (let k = 0; k < layers; k++) for (let t = 0; t < tris.length; t++) {
    const id = k * tris.length + t;
    elem(k, t, e); conn.set(e, id * 15);
    mats[id] = frac[id] === 0 ? Ve[t] : cut.get(id) || Ke[t];
    if (frac[id] > 0) for (const n of e) used[n] = 1;
  }

  const xe = new Float64Array(45);
  const apply = (x, y, free) => {
    y.fill(0);
    for (let id = 0; id < mats.length; id++) {
      const K = mats[id], o = id * 15;
      for (let i = 0; i < 15; i++) { const n = 3 * conn[o + i]; xe[3 * i] = x[n]; xe[3 * i + 1] = x[n + 1]; xe[3 * i + 2] = x[n + 2]; }
      for (let i = 0; i < 45; i++) {
        let s = 0; const q = i * 45;
        for (let j = 0; j < 45; j++) s += K[q + j] * xe[j];
        y[3 * conn[o + (i / 3 | 0)] + i % 3] += s;
      }
    }
    for (let i = 0; i < ndof; i++) if (!free[i]) y[i] = 0;
  };

  /** 组装载荷。traction(tag, z, r, nz, nr, φ) 返回面力，body(r) 返回径向体力。 */
  const load = ({ traction, body }) => {
    const f = new Float64Array(ndof);
    for (const { n, tag } of mesh.edges) {
      if (!traction || !traction.tags.has(tag)) continue;
      const Q = n.map(i => P[i]);
      for (const [s, ws] of G3) {
        const h = [s * (s - 1) / 2, s * (s + 1) / 2, 1 - s * s], d = [s - 0.5, s + 0.5, -2 * s];
        let z = 0, r = 0, dz = 0, dr = 0;
        for (let i = 0; i < 3; i++) { z += h[i] * Q[i][0]; r += h[i] * Q[i][1]; dz += d[i] * Q[i][0]; dr += d[i] * Q[i][1]; }
        const J = Math.hypot(dz, dr), nz = -dr / J, nr = dz / J; // 外法线
        for (let k = 0; k < layers; k++) for (let m = 0; m < 4; m++) for (const [g, wg] of G2) {
          const t = -1 + (2 * m + 1 + g) / 4, T = traction.at(z, r, nz, nr, (k + (t + 1) / 2) * dPhi);
          if (!T) continue;
          const w = ws * wg / 4 * J * r * dPhi / 2;
          for (let i = 0; i < 3; i++) {
            const c = i < 2; // 8 节点面单元：角节点另有层间中点
            const v = c ? [cornerN(i, s, t, -1), cornerN(i, s, t, 1)] : [(1 - s * s) * (1 - t) / 2, (1 - s * s) * (1 + t) / 2];
            for (let j = 0; j < 3; j++) { f[3 * node(k, n[i]) + j] += w * v[0] * T[j]; f[3 * node(k + 1, n[i]) + j] += w * v[1] * T[j]; }
            if (c) { const q = (1 - t * t) * (1 + (i ? s : -s)) / 2; for (let j = 0; j < 3; j++) f[3 * middle(k, n[i]) + j] += w * q * T[j]; }
          }
        }
      }
    }
    if (body) for (let id = 0; id < mats.length; id++) {
      if (frac[id] === 0) continue;
      const t = id % tris.length, flags = cutFlags.get(id);
      const point = (a, b, g, w) => { at(tris[t], a, b, g); const q = w * pt.J * pt.r * dPhi / 2 * body(pt.r); for (let i = 0; i < 15; i++) f[3 * conn[id * 15 + i]] += q * N[i]; };
      if (flags) cutPts.forEach(([a, b, g, w], q) => { if (flags[q]) point(a, b, g, w); }); // 切割单元只在实体积分点上加体力
      else for (const [a, b, w] of TRI6) for (const [g, h] of G3) point(a, b, g, w * h);
    }
    return f;
  };
  const cornerN = (i, s, t, q) => { const a = i ? s : -s, b = q * t; return (1 + a) * (1 + b) * (a + b - 1) / 4; };

  let harmonics = null;
  /** 预处理共轭梯度。sym=true：端面 u_φ=0；false（扭转）：端面 u_r=u_z=0。 */
  const solve = (f, sym, fixed, progress = () => {}, tol = 1e-6) => {
    const free = new Uint8Array(ndof).fill(1);
    const each = (i, k) => { const [z, r] = P[i], b = fixed(z, r); if (b) for (let j = 0; j < 3; j++) if (b[j]) free[3 * k + j] = 0; };
    for (let k = 0; k <= layers; k++) for (let i = 0; i < ns; i++) {
      each(i, node(k, i));
      if (k === 0 || k === layers) for (const j of sym ? [1] : [0, 2]) free[3 * node(k, i) + j] = 0;
      if (k < layers && i < corners) each(i, middle(k, i));
    }
    harmonics ??= harmonicFactors({ Ke, tris, ns, corners, layers, fixedDof: (i, a) => { const b = fixed(...P[i]); return b && b[a]; } });
    const pre = createPreconditioner({ free, layers, plane, ns, corners, harmonics, sym });
    const x = new Float64Array(ndof), r = f.slice(), z = new Float64Array(ndof), p = new Float64Array(ndof), q = new Float64Array(ndof);
    for (let i = 0; i < ndof; i++) if (!free[i]) r[i] = 0;
    let bb = 0; for (let i = 0; i < ndof; i++) bb += r[i] * r[i];
    if (!bb) return { x, iterations: 0, residual: 0 };
    pre(r, z); p.set(z);
    let rz = 0; for (let i = 0; i < ndof; i++) rz += r[i] * z[i];
    let it = 0, rel = 1;
    for (; it < 6000 && rel > tol; it++) {
      apply(p, q, free);
      let pq = 0; for (let i = 0; i < ndof; i++) pq += p[i] * q[i];
      const al = rz / pq; let rr = 0;
      for (let i = 0; i < ndof; i++) { x[i] += al * p[i]; r[i] -= al * q[i]; rr += r[i] * r[i]; }
      rel = Math.sqrt(rr / bb);
      if (it % 20 === 0) progress(Math.min(1, Math.log(rel) / Math.log(tol)));
      pre(r, z);
      let n = 0; for (let i = 0; i < ndof; i++) n += r[i] * z[i];
      const be = n / rz; rz = n;
      for (let i = 0; i < ndof; i++) p[i] = z[i] + be * p[i];
    }
    if (rel > tol * 100) throw new Error('应力计算没有收敛');
    return { x, iterations: it, residual: rel };
  };

  const strainAt = (o, x, out) => { // 当前 at() 位置的应力
    let e1 = 0, e2 = 0, e3 = 0, g1 = 0, g2 = 0, g3 = 0;
    for (let i = 0; i < 15; i++) {
      const n = 3 * conn[o + i], u = x[n], v = x[n + 1], s = x[n + 2], h = N[i] / pt.r;
      e1 += Nr[i] * u; e2 += h * u + Np[i] * v; e3 += Nz[i] * s;
      g1 += Np[i] * u + (Nr[i] - h) * v; g2 += Nz[i] * v + Np[i] * s; g3 += Nz[i] * u + Nr[i] * s;
    }
    const tr = lam * (e1 + e2 + e3);
    out[0] = tr + 2 * mu * e1; out[1] = tr + 2 * mu * e2; out[2] = tr + 2 * mu * e3; out[3] = mu * g1; out[4] = mu * g2; out[5] = mu * g3;
  };
  /**
   * 节点应力，分量 rr, φφ, zz, rφ, φz, rz。完整单元在节点上直接取值；
   * 切割单元先在有材料的点上取样并做线性拟合，再求节点值，避免孔内的虚假数值混进来。
   */
  const stress = x => {
    const W = new Float64Array(nn), acc = new Float64Array(nn * 6), out = new Float32Array(nn * 6), v = new Float64Array(6);
    for (let id = 0; id < mats.length; id++) {
      if (frac[id] === 0) continue;
      const t = id % tris.length, k = (id - t) / tris.length, T = tris[t], o = id * 15, w = frac[id] ** 2;
      let fit = null;
      if (frac[id] < 1) {
        const M = new Float64Array(16), R = new Float64Array(24);
        for (let q = 0; q < cutPts.length; q += 2) {
          const [a, b, g, wq] = cutPts[q]; at(T, a, b, g);
          if (!solid(pt.z, pt.r, (k + (g + 1) / 2) * dPhi)) continue;
          strainAt(o, x, v);
          const h = [1, a - 1 / 3, b - 1 / 3, g];
          for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) M[4 * i + j] += wq * h[i] * h[j]; for (let j = 0; j < 6; j++) R[6 * i + j] += wq * h[i] * v[j]; }
        }
        for (let i = 1; i < 4; i++) M[5 * i] += 0.02 * M[0] * (i < 3 ? 0.06 : 0.33); // 材料很少时退化为常数
        if (M[0] === 0) continue;
        fit = solve4(M, R);
      }
      for (let q = 0; q < 15; q++) {
        const L = NODE_L[q < 12 ? q % 6 : q - 12], g = q < 6 ? -1 : q < 12 ? 1 : 0, n = conn[o + q];
        if (fit) for (let j = 0; j < 6; j++) v[j] = fit[j] + fit[6 + j] * (L[1] - 1 / 3) + fit[12 + j] * (L[2] - 1 / 3) + fit[18 + j] * g;
        else { at(T, L[1], L[2], g); strainAt(o, x, v); }
        for (let j = 0; j < 6; j++) acc[6 * n + j] += w * v[j];
        W[n] += w;
      }
    }
    for (let i = 0; i < nn; i++) if (W[i]) for (let j = 0; j < 6; j++) out[6 * i + j] = acc[6 * i + j] / W[i];
    return out;
  };
  return { load, solve, stress, node, middle, nn, ndof, frac, used, layers, Phi, plane, ns, corners, cutCount: cut.size };
}

/**
 * 预处理：把孔补上之后，结构沿圆周处处相同，可以按余弦/正弦谐波完全解耦，
 * 每个谐波只剩一个截面大小的带状方程组，用 Cholesky 直接求解。
 */
function harmonicFactors({ Ke, tris, ns, corners, layers, fixedDof }) {
  // 截面节点按 RCM 排序，压缩带宽
  const adj = Array.from({ length: ns }, () => new Set());
  for (const T of tris) for (const a of T) for (const b of T) if (a !== b) adj[a].add(b);
  const order = [], seen = new Uint8Array(ns);
  const far = s => { const q = [s], v = new Set(q); for (let i = 0; i < q.length; i++) for (const b of adj[q[i]]) if (!v.has(b)) { v.add(b); q.push(b); } return q[q.length - 1]; };
  for (let s = 0; s < ns; s++) if (!seen[s]) {
    const q = [far(far(s))]; seen[q[0]] = 1;
    for (let i = 0; i < q.length; i++) for (const b of [...adj[q[i]]].sort((x, y) => adj[x].size - adj[y].size)) if (!seen[b]) { seen[b] = 1; q.push(b); }
    order.push(...q);
  }
  const pos = new Int32Array(ns + corners); let n = 0;
  for (const i of order) { pos[i] = n; n += 3; if (i < corners) { pos[ns + i] = n; n += 3; } }
  const first = new Int32Array(n).map((_, i) => i);
  const loc = tris.map(T => [...T.map(i => pos[i]), ...T.map(i => pos[i]), ...T.slice(0, 3).map(i => pos[ns + i])]);
  for (const l of loc) { const m = Math.min(...l); for (const q of l) for (let a = 0; a < 3; a++) first[q + a] = Math.min(first[q + a], m); }
  const start = new Int32Array(n + 1); for (let i = 0; i < n; i++) start[i + 1] = start[i] + i - first[i] + 1;
  const isFixed = new Uint8Array(n);
  for (let i = 0; i < ns + corners; i++) for (let a = 0; a < 3; a++) if (fixedDof(i < ns ? i : i - ns, a)) isFixed[pos[i] + a] = 1;

  const factor = th => {
    const A = new Float64Array(start[n]), re = new Float64Array(45), im = new Float64Array(45);
    for (let i = 0; i < 15; i++) {
      const ph = i < 6 ? -th / 2 : i < 12 ? th / 2 : 0, c = Math.cos(ph), q = Math.sin(ph);
      for (const a of [0, 2]) { re[3 * i + a] = c; im[3 * i + a] = q; }
      re[3 * i + 1] = q; im[3 * i + 1] = -c; // 乘以 -i：u_φ 用正弦
    }
    Ke.forEach((K, t) => {
      const l = loc[t];
      for (let i = 0; i < 45; i++) {
        const gi = l[i / 3 | 0] + i % 3;
        for (let j = 0; j < 45; j++) { const gj = l[j / 3 | 0] + j % 3; if (gj <= gi) A[start[gi] + gj - first[gi]] += (re[i] * re[j] + im[i] * im[j]) * K[45 * i + j]; }
      }
    });
    for (let i = 0; i < n; i++) {
      const si = start[i] - first[i];
      if (isFixed[i]) { for (let j = first[i]; j < i; j++) A[si + j] = 0; A[si + i] = 1; continue; }
      for (let j = first[i]; j <= i; j++) {
        if (j < i && isFixed[j]) { A[si + j] = 0; continue; }
        const sj = start[j] - first[j]; let v = A[si + j];
        if (j === i) v *= 1 + 1e-10;
        for (let k = Math.max(first[i], first[j]); k < j; k++) v -= A[si + k] * A[sj + k];
        A[si + j] = j === i ? Math.sqrt(Math.max(v, 1e-12)) : v / A[sj + j];
      }
    }
    return A;
  };
  const F = Array.from({ length: layers + 1 }, (_, m) => factor(Math.PI * m / layers));
  const solve = (m, b) => {
    const A = F[m];
    for (let i = 0; i < n; i++) { const s = start[i] - first[i]; let v = b[i]; for (let k = first[i]; k < i; k++) v -= A[s + k] * b[k]; b[i] = v / A[s + i]; }
    for (let i = n - 1; i >= 0; i--) { const s = start[i] - first[i], v = b[i] /= A[s + i]; for (let k = first[i]; k < i; k++) b[k] -= A[s + k] * v; }
  };
  return { pos, n, solve };
}

function createPreconditioner({ free, layers, plane, ns, corners, harmonics, sym }) {
  // 三角函数表：半层为单位
  const cs = [], sn = [];
  for (let m = 0; m <= layers; m++) { cs.push(new Float64Array(2 * layers + 1).map((_, h) => Math.cos(Math.PI * m * h / 2 / layers))); sn.push(new Float64Array(2 * layers + 1).map((_, h) => Math.sin(Math.PI * m * h / 2 / layers))); }
  const { pos, n, solve } = harmonics, b = new Float64Array(n), rows = ns + corners, flip = sym ? 1 : -1;
  return (r, z) => {
    z.fill(0);
    for (let m = 0; m <= layers; m++) {
      const C = sym ? cs[m] : sn[m], Q = sym ? sn[m] : cs[m];
      b.fill(0);
      for (let k = 0; k <= layers; k++) for (let i = 0, lim = k < layers ? rows : ns; i < lim; i++) {
        const h = i < ns ? 2 * k : 2 * k + 1, o = 3 * (k * plane + i), q = pos[i];
        b[q] += 2 * C[h] * r[o]; b[q + 1] += 2 * flip * Q[h] * r[o + 1]; b[q + 2] += 2 * C[h] * r[o + 2];
      }
      solve(m, b);
      const w = m === 0 || m === layers ? 0.5 / layers : 1 / layers;
      for (let k = 0; k <= layers; k++) for (let i = 0, lim = k < layers ? rows : ns; i < lim; i++) {
        const h = i < ns ? 2 * k : 2 * k + 1, o = 3 * (k * plane + i), q = pos[i];
        z[o] += w * C[h] * b[q]; z[o + 1] += w * flip * Q[h] * b[q + 1]; z[o + 2] += w * C[h] * b[q + 2];
      }
    }
    for (let i = 0; i < z.length; i++) if (!free[i]) z[i] = 0;
  };
}

/** 4×4 对称正定方程，6 个右端项。 */
function solve4(M, R) {
  for (let i = 0; i < 4; i++) for (let k = i + 1; k < 4; k++) {
    const f = M[4 * k + i] / M[5 * i];
    for (let j = i; j < 4; j++) M[4 * k + j] -= f * M[4 * i + j];
    for (let j = 0; j < 6; j++) R[6 * k + j] -= f * R[6 * i + j];
  }
  for (let i = 3; i >= 0; i--) for (let j = 0; j < 6; j++) {
    let v = R[6 * i + j];
    for (let k = i + 1; k < 4; k++) v -= M[4 * i + k] * R[6 * k + j];
    R[6 * i + j] = v / M[5 * i];
  }
  return R;
}
