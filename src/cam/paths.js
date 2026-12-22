// 刀路。车削：把截面看成“高度场”，按刀片真实外形求每个位置能到达的最深点，所以不会过切。
// 铣削：腹板孔和窗口从正面铣，杯壁孔用第四轴分度钻。
import { sample } from '../core/contour.js';
import { MATERIALS } from '../core/spool.js';
import { windowContour } from '../core/web.js';

export const STEP = 0.01;
/** 用户可改的工艺参数。默认值是假设的起点，不是推荐值。 */
export const SETUP = {
  stock: 0, maxRpm: 6000, millRpm: 10000, speed: 100, coolant: true, offset: 'G54', safeX: 120, safeZ: 80,
  grooveW: 2, faceW: 2, noseR: 0.2, partW: 2, finish: 0.1,
};
const CUT = { al7075: [200, 1], al6061: [200, 1], mg: [200, 1], ti: [40, 0.5] }; // 切削速度 m/min、进给系数

/** 截面在 u 方向每一格的最高材料面。pts 为闭合折线 (u, h)。base 为没有材料处的值。 */
export function heightField(pts, u0, u1, base) {
  const n = Math.round((u1 - u0) / STEP) + 1, H = new Float64Array(n).fill(base);
  for (let i = 0; i < pts.length; i++) {
    const [a, p] = pts[i], [b, q] = pts[(i + 1) % pts.length];
    const lo = Math.max(0, Math.ceil((Math.min(a, b) - u0) / STEP - 1e-6)), hi = Math.min(n - 1, Math.floor((Math.max(a, b) - u0) / STEP + 1e-6));
    for (let k = lo; k <= hi; k++) { const u = u0 + k * STEP, t = b === a ? 1 : Math.min(1, Math.max(0, (u - a) / (b - a))); H[k] = Math.max(H[k], b === a ? Math.max(p, q) : p + (q - p) * t); }
  }
  return { u0, H };
}
/** 平底带圆角刀片的底部轮廓：距最低点的高度。 */
export function insertProfile(w, rc) {
  return Float64Array.from({ length: Math.round(w / STEP) + 1 }, (_, i) => { const v = Math.min(i * STEP, w - i * STEP); return v >= rc ? 0 : rc - Math.sqrt(Math.max(0, rc * rc - (rc - v) ** 2)); });
}
function reach({ u0, H }, g) { // 刀片左边在 u 时允许的最低位置
  return { u0, Y: Float64Array.from({ length: H.length - g.length + 1 }, (_, i) => { let m = -Infinity; for (let k = 0; k < g.length; k++) { const v = H[i + k] - g[k]; if (v > m) m = v; } return m; }) };
}
const grow = (Y, a) => { const k = Math.round(a / STEP); return Y.map((_, i) => { let m = -Infinity; for (let j = Math.max(0, i - k); j <= Math.min(Y.length - 1, i + k); j++) m = Math.max(m, Y[j]); return m + a; }); };
/** 折线简化（误差 tol）。 */
function simplify(p, tol) {
  if (p.length < 3) return p;
  const [a, b] = [p[0], p[p.length - 1]], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  let m = 0, at = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = L > 1e-9 ? Math.abs(dx * (p[i][1] - a[1]) - dy * (p[i][0] - a[0])) / L : Math.hypot(p[i][0] - a[0], p[i][1] - a[1]); if (d > m) { m = d; at = i; } }
  return m <= tol ? [a, b] : [...simplify(p.slice(0, at + 1), tol).slice(0, -1), ...simplify(p.slice(at), tol)];
}

/**
 * 切槽/端面槽：先啄式粗插，再从两侧向中间精修。
 * top 为毛坯面高度；返回 [{g, u, y, f}]，u 为刀片左边位置。
 */
function plungeAndFinish(field, w, rc, top, { allow, clear, fRough, fFinish, uMin, uMax }) {
  const { u0, Y } = reach(field, insertProfile(w, rc)), R = grow(Y, allow), moves = [], idx = u => Math.min(Y.length - 1, Math.max(0, Math.round((u - u0) / STEP)));
  const safe = top + clear, a = idx(uMin), b = idx(uMax), G = (g, u, y, f) => moves.push({ g, u, y, f });
  // 粗加工：从中间向两侧
  const span = (b - a) * STEP, n = Math.max(1, Math.ceil(span / (0.7 * w))), us = Array.from({ length: n + 1 }, (_, i) => a + Math.round((b - a) * i / n));
  us.sort((p, q) => Math.abs(p - (a + b) / 2) - Math.abs(q - (a + b) / 2));
  G(0, u0 + us[0] * STEP, safe);
  for (const i of us) {
    const u = u0 + i * STEP, deep = R[i];
    if (deep >= top - 0.02) continue;
    G(0, u, safe);
    for (let y = top; y > deep + 1e-9;) { y = Math.max(deep, y - 0.8); G(1, u, y, fRough); if (y > deep) G(1, u, y + 0.3, fFinish * 4); }
    G(0, u, safe);
  }
  // 精加工：最深处为界，左右各走一遍
  let low = a; for (let i = a; i <= b; i++) if (Y[i] < Y[low] - 1e-9) low = i;
  let hi = low; while (hi < b && Y[hi + 1] <= Y[low] + 1e-6) hi++;
  const meet = Math.round((low + hi) / 2), lap = Math.round(0.3 / STEP);
  for (const [s, e, d] of [[a, Math.min(b, meet + lap), 1], [b, Math.max(a, meet - lap), -1]]) {
    const pts = [];
    for (let i = s; d > 0 ? i <= e : i >= e; i += d) {
      const y = Math.min(Y[i], safe), prev = pts[pts.length - 1], u = u0 + i * STEP;
      if (prev && Math.abs(prev[1] - y) > 0.05) pts.push(y > prev[1] ? [prev[0], y] : [u, prev[1]]); // 陡壁走竖直线，先退后移
      pts.push([u, y]);
    }
    const path = split(pts).flatMap((q, i) => simplify(q, 0.002).slice(i ? 1 : 0));
    G(0, path[0][0], safe);
    path.forEach(q => G(1, q[0], q[1], fFinish));
    G(1, path[path.length - 1][0], path[path.length - 1][1] + 0.05, fFinish);
    G(0, path[path.length - 1][0], safe);
  }
  return moves;
}
/** 在竖直段处断开，免得简化时把陡壁变成斜线。 */
function split(p) {
  const out = [[p[0]]];
  for (let i = 1; i < p.length; i++) { out[out.length - 1].push(p[i]); if (p[i][0] === p[i - 1][0]) { const l = out[out.length - 1]; if (l.length > 2) out.splice(out.length - 1, 1, l.slice(0, -1), [p[i - 1], p[i]]); out.push([p[i]]); } }
  return out.filter(q => q.length > 1);
}

/** 杯体两侧边缘实际的最左、最右位置。 */
export function flangeEnds(g) {
  const z = sample(g.segments, 0.02).flat().filter(q => q.p[1] > g.Rb).map(q => q.p[0]);
  return [Math.min(...z), Math.max(...z)];
}
const outlinePts = r => sample(r.geom.segments, 0.02).flat().map(q => q.p);

export function makePrograms(r, input = {}) {
  const s = { ...SETUP, ...input }, p = r.params, g = r.geom, [vc, ff] = CUT[p.material], warn = [];
  const Rst = (s.stock || Math.ceil(p.D + 2)) / 2, [zFL, zFR] = flangeEnds(g), zR = Math.max(zFR, p.webZ + p.hubL / 2), zL = Math.min(zFL, p.webZ - p.hubL / 2), total = zR - zL;
  if (s.safeX < 2 * Rst + 20) { s.safeX = Math.ceil(2 * Rst + 20); warn.push(`换刀位置 X 离毛坯太近，已改为直径 ${s.safeX} mm。`); }
  if (Rst < g.Rf + 0.3) warn.push('毛坯直径太小，至少要比外径大 0.6 mm。');
  if (s.safeZ < Rst + 10) { s.safeZ = Math.ceil(Rst + 10); warn.push(`安全高度太低，已改为 ${s.safeZ} mm。`); }
  const rpm = (d, max) => Math.max(200, Math.round(Math.min(max, 1000 * vc * s.speed / 100 / (Math.PI * d)) / 10) * 10);
  const sharp = [['槽底 R 角', r.used.rRoot], ['背面 R 角', r.used.rBack, true], ['腹板 R 角', r.used.rWeb]];
  for (const [n, v, convex] of sharp) if (!convex && v < s.noseR - 1e-6) warn.push(`${n}是 ${v.toFixed(2)} mm，小于刀尖圆角 ${s.noseR} mm，角落会留下 R${s.noseR}。`);
  if (p.material === 'mg') warn.push('镁合金切屑易燃：不要用水基切削液，备好 D 类灭火器，并由有经验的人操作。');
  const nose = Math.min(s.noseR, s.grooveW / 2 - 0.05, s.faceW / 2 - 0.05), pts = outlinePts(r), checks = [], programs = [];
  const cavityGap = Math.min(g.Ri - p.hubD / 2);
  if (s.faceW > cavityGap * 0.8) warn.push(`内腔只有 ${cavityGap.toFixed(1)} mm 宽，端面槽刀 ${s.faceW} mm 太宽。`);
  if (s.grooveW > 2 * g.zIn * 0.6) warn.push('线槽太窄，切槽刀太宽。');

  const drillD = p.shaftD - 0.2;
  const lathe = (number, side) => { // side=1 右侧朝外；-1 调头后左侧朝外。程序 Z0 = 朝外一端的端面
    const face = side > 0 ? zR : -zL, flip = pts.map(([z, q]) => [side * z, q]), ops = [], feed = (n, f) => n * f * ff;
    const Z = z => z - face, add = (tool, name, desc, d, moves, extra) => { const n = rpm(d, s.maxRpm); ops.push({ tool, name, desc, rpm: n, moves: moves(n), shape: { 1: { t: 'od' }, 2: { t: 'drill', d: 1 }, 3: { t: 'drill', d: drillD }, 4: { t: 'drill', d: p.shaftD }, 5: { t: 'groove', w: s.grooveW }, 6: { t: 'face', w: s.faceW }, 7: { t: 'groove', w: s.partW } }[tool], ...extra }); };
    const from = side > 0 ? 1 : 0.3; // 端面余量
    add(1, 'FACE AND TURN OD', 'OD TOOL 80 DEG, NOSE R0.4, SET AT TOOL TIP', 2 * Rst, n => {
      const m = [{ g: 0, x: Rst + 2, z: from + 1 }], F = feed(n, 0.08);
      for (let z = from - 0.5; z > 0; z -= 0.5) m.push({ g: 0, x: Rst + 1, z }, { g: 1, x: -0.4, z, f: F }, { g: 0, x: -0.4, z: z + 0.5 }, { g: 0, x: Rst + 1, z: z + 0.5 });
      m.push({ g: 0, x: Rst + 1, z: 0 }, { g: 1, x: -0.4, z: 0, f: F * 0.6 }, { g: 0, x: -0.4, z: 1 }, { g: 0, x: Rst + 1, z: 1 });
      if (side > 0) {
        const end = -(total + 0.3 + s.partW + 0.5);
        for (let x = Rst - 0.5; x > g.Rf + s.finish; x -= 0.5) m.push({ g: 0, x, z: 1 }, { g: 1, x, z: end, f: F }, { g: 1, x: x + 0.5, z: end, f: F }, { g: 0, x: x + 0.5, z: 1 });
        m.push({ g: 0, x: g.Rf, z: 1 }, { g: 1, x: g.Rf, z: end, f: F * 0.6 }, { g: 1, x: Rst + 1, z: end, f: F }, { g: 0, x: Rst + 1, z: 1 });
      }
      return m;
    });
    if (side > 0) {
      const deep = -(total + 0.8), through = -(total + 0.3 + s.partW + 0.5), peck = (tool, name, desc, d, q, end, f) => add(tool, name, desc, d, n => {
        const m = [{ g: 0, x: 0, z: 3 }]; let z = 0;
        while (z > end + 1e-9) { const to = Math.max(end, z - q); m.push({ g: 0, x: 0, z: z + 0.3 }, { g: 1, x: 0, z: to, f: feed(n, f) }, { g: 0, x: 0, z: 3 }); z = to; }
        return m;
      });
      peck(2, 'CENTER DRILL', 'CENTER DRILL', 2, 1, -1, 0.02);
      peck(3, 'DRILL BORE', `TWIST DRILL D${drillD.toFixed(2)}`, drillD, drillD * 0.6, through - drillD * 0.3, 0.03);
      add(4, 'REAM BORE', `REAMER D${p.shaftD.toFixed(3)} H7`, p.shaftD * 4, n => [{ g: 0, x: 0, z: 3 }, { g: 1, x: 0, z: deep, f: feed(n, 0.08) }, { g: 1, x: 0, z: 3, f: feed(n, 0.2) }]);
      // 线槽
      const U0 = -p.W / 2 - s.grooveW - 0.5, U1 = p.W / 2 + s.grooveW + 0.5, F = heightField(flip, U0, U1, 0);
      for (let i = 0; i < F.H.length; i++) { const z = U0 + i * STEP; if (Math.abs(z) > p.W / 2 - 1e-6 || z < -p.W / 2 + p.tFlange / 2 || z > p.W / 2 - p.tFlange / 2) F.H[i] = Math.max(F.H[i], g.Rf); }
      add(5, 'TURN LINE GROOVE', `OD GROOVE TOOL W${s.grooveW} CORNER R${nose}, SET AT LEFT CORNER`, 2 * g.Rf, n => plungeAndFinish(F, s.grooveW, nose, g.Rf, { allow: s.finish, clear: 1, fRough: feed(n, 0.03), fFinish: feed(n, 0.05), uMin: -p.W / 2 + p.tFlange / 2, uMax: p.W / 2 - p.tFlange / 2 - s.grooveW })
        .map(m => ({ g: m.g, x: m.y, z: Z(m.u), f: m.f })), { check: { type: 'groove', field: F, w: s.grooveW, rc: nose, top: g.Rf, shift: face, lo: -p.W / 2 + p.tFlange / 2, hi: p.W / 2 - p.tFlange / 2 } });
    }
    // 端面和内腔：u = 半径，h = 朝外方向的 z
    const Fc = heightField(flip.map(([z, q]) => [q, z]), 0, Rst + s.faceW + 1, -1e3), hubTop = side * p.webZ + p.hubL / 2;
    for (let i = 0; i < Fc.H.length; i++) { const q = i * STEP; if (q < g.Rs + 0.02) Fc.H[i] = hubTop; if (q > g.Rf - 1e-6) Fc.H[i] = p.W / 2 - Math.max(0.5, r.used.rRim + 0.2); }
    const uMin = Math.max(0.1, g.Rs - 0.5);
    add(6, 'FACE AND INNER CAVITY', `FACE GROOVE TOOL W${s.faceW} CORNER R${nose}, REACH ${Math.ceil(face - (side * p.webZ + p.tWeb / 2) + 2)}, SET AT OUTER CORNER`, 2 * g.Ri, n => plungeAndFinish(Fc, s.faceW, nose, face, { allow: s.finish, clear: 1, fRough: feed(n, 0.03), fFinish: feed(n, 0.05), uMin, uMax: g.Rf - 0.2 })
      .map(m => ({ g: m.g, x: m.u + s.faceW, z: Z(m.y), f: m.f })), { check: { type: 'cavity', field: Fc, w: s.faceW, rc: nose, top: face, shift: face, lo: g.Rs + 0.02, hi: g.Rf - 0.01 } });
    if (side > 0) add(7, 'PART OFF', `PARTING BLADE W${s.partW}, SET AT LEFT CORNER, USE PART CATCHER`, 2 * g.Rf, n => {
      const z = -(total + 0.3 + s.partW), m = [{ g: 0, x: Rst + 1, z }]; let x = Rst;
      const inner = drillD / 2 - 0.3; // 整个刀宽范围都已钻通，切到孔壁以内才算切断
      while (x > inner) { const to = Math.max(inner, x - 1); m.push({ g: 1, x: to, z, f: feed(n, 0.03) }, { g: 0, x: to + 0.3, z }); x = to; }
      m.push({ g: 0, x: Rst + 1, z });
      return m;
    });
    return { kind: 'lathe', number, title: side > 0 ? 'OP10 TURN SIDE A' : 'OP20 TURN SIDE B', ops,
      notes: ['X IS DIAMETER, Z0 IS FINISHED FACE', side > 0 ? `STOCK D${(2 * Rst).toFixed(1)}, STICK OUT ${Math.ceil(total + s.partW + 10)}` : 'HOLD IN SOFT JAWS OR SHORT EXPANDING MANDREL, STOCK 0.3 ON FACE', ...side > 0 ? [] : ['MANDREL END MUST STAY 0.5 BELOW HUB FACE, NO NUT IN FRONT']] };
  };
  for (const [n, side] of [[1001, 1], [1002, -1]]) programs.push({ ...lathe(n, side), lathe: { side, face: side > 0 ? zR : -zL, Rst, total, partW: s.partW, hubTop: side * p.webZ + p.hubL / 2 } });

  // 腹板：从右侧加工，Z0 = 右端面，X0Y0 = 轴线
  const w = g.web, webTop = g.w1 - zR, webBottom = g.w0 - zR - 0.3;
  if (w.n) {
    const ops = [];
    if (w.style === 'posts') {
      const d = [4, 3, 2.5, 2, 1.5, 1].find(q => q <= 2 * w.rc + 1e-9) ?? 1, rt = d / 2, n = rpm(d, s.millRpm), F = n * 2 * 0.012 * d / 2 * ff;
      if (2 * w.rc < 1) warn.push(`柱子根部 R 角 ${w.rc.toFixed(2)} mm 小于最小的 1 mm 立铣刀半径，角落会留下 R0.5。`);
      let lo = rt, hi = (w.rb - w.ra) / 2 + 1;
      if (!windowContour(w, rt)) warn.push(`窗口太小，${d} mm 立铣刀进不去，没有生成窗口刀路。`);
      else {
        for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (windowContour(w, m)) lo = m; else hi = m; }
        const offs = [], steps = Math.max(1, Math.ceil((lo * 0.999 - rt) / (0.4 * d))); for (let k = steps; k >= 0; k--) offs.push(rt + (lo * 0.999 - rt) * k / steps);
        const moves = [], ap = 0.25 * d, layers = Math.ceil((webTop - webBottom) / ap);
        for (let i = 0; i < w.n; i++) {
          const a = 2 * Math.PI * i / w.n, C = Math.cos(a), S = Math.sin(a), rot = q => [q[0] * C - q[1] * S, q[0] * S + q[1] * C];
          const loop = (off, z0, z1) => {
            const segs = windowContour(w, off).filter(q => Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]) > 2e-3), L = segs.map(q => q.type === 'line' ? Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]) : q.R * Math.abs(q.a1 - q.a0)), T = L.reduce((x, y) => x + y);
            const [x, y] = rot(segs[0].a); let sum = 0;
            const seq = [{ g: 1, x, y, f: F }];
            segs.forEach((q, j) => { sum += L[j]; const [X, Y] = rot(j === segs.length - 1 ? segs[0].a : q.b), z = z0 + (z1 - z0) * sum / T; if (q.type === 'line') seq.push({ g: 1, x: X, y: Y, z, f: F });
              else if (z0 !== z1) { // 斜向下刀时把圆弧拆成短直线：各系统的螺旋指令写法不同
                const m = Math.max(2, Math.ceil(Math.abs(q.a1 - q.a0) / Math.min(0.5, 2 * Math.acos(Math.max(0, 1 - 0.005 / q.R))))), zs = z - (z1 - z0) * L[j] / T;
                for (let k = 1; k <= m; k++) { const t = q.a0 + (q.a1 - q.a0) * k / m, [u, v] = k === m ? [X, Y] : rot([q.cz + q.R * Math.cos(t), q.cr + q.R * Math.sin(t)]); seq.push({ g: 1, x: u, y: v, z: zs + (z - zs) * k / m, f: F }); }
              } else { const [sx, sy] = rot(q.a), [cx, cy] = rot([q.cz, q.cr]); seq.push({ g: q.a1 > q.a0 ? 3 : 2, x: X, y: Y, z, i: cx - sx, j: cy - sy, f: F }); } });
            return seq;
          };
          const [x, y] = rot(windowContour(w, offs[0]).filter(q => Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]) > 2e-3)[0].a);
          moves.push({ g: 0, x, y, z: undefined }, { g: 0, x, y, z: 3 }, { g: 0, x, y, z: webTop + 0.3 }, { g: 1, x, y, z: webTop, f: F / 3 });
          for (let k = 0; k < layers; k++) {
            const z0 = webTop + (webBottom - webTop) * k / layers, z1 = webTop + (webBottom - webTop) * (k + 1) / layers;
            moves.push(...loop(offs[0], z0, z1)); for (const o of offs) moves.push(...loop(o, z1, z1));
          }
          moves.push({ g: 0, x: undefined, y: undefined, z: 3 });
        }
        ops.push({ tool: 1, name: 'MILL WEB WINDOWS', desc: `END MILL D${d}, REACH ${Math.ceil(-webBottom + 1)}`, rpm: n, moves, check: { type: 'web', d, webTop, webBottom, z0: zR } });
      }
    } else {
      const d = 2 * w.a, n = rpm(d, s.millRpm), F = n * 0.02 * Math.sqrt(d) / 2 * ff, end = webBottom - 0.3 * d, moves = [];
      for (let i = 0; i < w.n; i++) {
        const x = w.r * Math.cos(2 * Math.PI * i / w.n), y = w.r * Math.sin(2 * Math.PI * i / w.n);
        moves.push({ g: 0, x, y }, { g: 0, z: 3 });
        for (let z = webTop; z > end + 1e-9;) { const to = Math.max(end, z - 0.5 * d); moves.push({ g: 0, z: z + 0.3 }, { g: 1, z: to, f: F }); z = to; if (z > end + 1e-9) moves.push({ g: 0, z: webTop + 1 }); }
        moves.push({ g: 0, z: 3 });
      }
      ops.push({ tool: 1, name: 'DRILL WEB HOLES', desc: `DRILL D${d.toFixed(2)}, REACH ${Math.ceil(-end + 1)}`, rpm: n, moves, check: { type: 'web', d, tip: 0.3 * d, webTop, webBottom, z0: zR } });
    }
    if (ops.length) programs.push({ kind: 'mill', number: 1003, title: 'OP30 MILL WEB', ops, notes: ['X0 Y0 IS SPOOL AXIS, Z0 IS RIGHT END FACE', 'CLEARANCE BELOW WEB REQUIRED'] });
  }
  if (g.holes.n) {
    const d = 2 * g.holes.a, n = rpm(d, s.millRpm), F = n * 0.02 * Math.sqrt(d) / 2 * ff, end = Math.sqrt(g.Ri ** 2 - g.holes.a ** 2) - 0.2 - 0.3 * d, moves = [];
    if (end < p.hubD / 2 + 0.5) warn.push('杯壁孔钻穿后离轮毂太近，请改用短刃立铣刀并核对行程。');
    for (const row of g.holes.rows) for (let i = 0; i < g.holes.n; i++) {
      const a = 360 * i / g.holes.n + row.phase * 180 / Math.PI, x = row.z - zFR;
      moves.push({ g: 0, x, y: 0, a }, { g: 0, z: g.Rf + 3 }, { g: 0, z: g.Rb + 0.5 });
      for (let z = g.Rb; z > end + 1e-9;) { const to = Math.max(end, z - 0.4 * d); moves.push({ g: 1, z: to, f: F }); z = to; if (z > end + 1e-9) moves.push({ g: 0, z: z + 0.3 }); }
      moves.push({ g: 0, z: g.Rf + 3 });
    }
    programs.push({ kind: 'mill', number: 1004, title: 'OP40 DRILL BARREL HOLES (4TH AXIS)', ops: [{ tool: 2, name: 'DRILL BARREL HOLES', desc: `DRILL D${d.toFixed(2)}, HOLDER MUST CLEAR FLANGES`, rpm: n, moves, check: { type: 'barrel', d, tip: 0.3 * d, x0: zFR } }], notes: ['A AXIS PARALLEL TO X. X0 IS RIGHT FLANGE END, Y0 Z0 IS SPOOL AXIS'] });
  }
  return { programs, warnings: warn, setup: s, stock: 2 * Rst };
}
