// 线杯参数 → 几何、重量、转动惯量、线容量。
// 长度 mm，密度 g/cm³，重量 g，转动惯量 g·cm²，线长 m。
import { roundedWindow, windowMoments } from './web.js';
import { arc, filletPolygon, line, quad, revolve, sample, selfIntersects } from './contour.js';

// E、屈服强度单位 MPa，是常见手册的典型值，不是保证值
export const MATERIALS = {
  al7075: { name: '铝合金 7075-T6', rho: 2.81, E: 71700, nu: 0.33, yield: 503 },
  al6061: { name: '铝合金 6061-T6', rho: 2.70, E: 68900, nu: 0.33, yield: 276 },
  mg: { name: '镁合金 AZ91D', rho: 1.81, E: 45000, nu: 0.35, yield: 160 },
  ti: { name: '钛合金 TC4', rho: 4.43, E: 113800, nu: 0.342, yield: 880 },
};
export const LINES = {
  pe: { name: 'PE 编织线', rho: 0.97 },
  nylon: { name: '尼龙线', rho: 1.14 },
  fc: { name: '碳素线', rho: 1.78 },
};
export const WEB_STYLES = { holes: { name: '打孔' }, posts: { name: '柱子' } };
export const SHAFT_RHO = 7.8; // 不锈钢轴
export const MIN_LIGAMENT = 0.4; // 孔与孔、孔与 R 角之间至少留的材料

/** 默认尺寸全部是假设值，不对应任何实物。 */
export const DEFAULTS = {
  D: 34, W: 22, d: 28,
  tFlange: 0.9, tWall: 0.7, tWeb: 1.0, taper: 6,
  rRoot: 1.2, rRim: 0.3, rBack: 1.5, rWeb: 0.6,
  holeD: 3, holeN: 16, holeRows: 2, stagger: true, webStyle: 'holes', webHoleD: 5, webHoleN: 6,
  postN: 5, postW: 2.5, postR: 1,
  webZ: 0, hubD: 7, hubL: 8, shaftD: 3, shaftL: 40,
  material: 'al7075', lineType: 'pe', lineD: 0.2, packing: 0.75, rimGap: 1,
};

const EPS = 1e-9;
const rad = deg => deg * Math.PI / 180;

/** 一个径向孔穿过内半径 ri、外半径 ro 的圆筒壁时去掉的体积和 ∫r²dV（孔口曲面按实际算）。 */
export function radialHole(a, ri, ro) {
  const f = g => quad(t => {
    const y = a * Math.sin(t), w = 2 * a * a * Math.cos(t) ** 2;
    return w * g(y, Math.sqrt(ri * ri - y * y), Math.sqrt(ro * ro - y * y));
  }, -Math.PI / 2, Math.PI / 2);
  return { V: f((y, xi, xo) => xo - xi), I: f((y, xi, xo) => (xo ** 3 - xi ** 3) / 3 + y * y * (xo - xi)) };
}

/** 绕线区轮廓：槽底、槽底 R 角、两侧斜边、边缘 R 角，上到 rFill。左右对称。 */
function lineRegion(root, rim, rFill) {
  const { arc: A, from, to } = root; // 右侧槽底角：from 在槽底，to 在侧边上
  const right = [];
  let top;
  if (A && rFill < to[1]) {
    const t = Math.asin((rFill - A.cr) / A.R); // 右侧圆弧，角度在 (-90°, 90°)
    top = [A.cz + A.R * Math.cos(t), rFill];
    right.push(arc(A.cz, A.cr, A.R, t, -Math.PI / 2));
  } else {
    const B = rim.from, E = rim.arc;
    if (E && rFill > B[1]) {
      let t = Math.PI - Math.asin((rFill - E.cr) / E.R); // 圆弧朝线槽的一侧
      while (t > E.a0 + EPS) t -= 2 * Math.PI;
      top = [E.cz + E.R * Math.cos(t), rFill];
      right.push(arc(E.cz, E.cr, E.R, t, E.a0), line(B, to));
    } else {
      const k = (rFill - to[1]) / (B[1] - to[1]);
      top = [to[0] + (B[0] - to[0]) * k, rFill];
      right.push(line(top, to));
    }
    if (A) right.push(arc(A.cz, A.cr, A.R, A.a1, A.a0));
  }
  const mirror = right.slice().reverse().map(s => s.type === 'line'
    ? line([-s.b[0], s.b[1]], [-s.a[0], s.a[1]])
    : arc(-s.cz, s.cr, s.R, Math.PI - s.a1, Math.PI - s.a0));
  return [line([-top[0], rFill], top), ...right, line(from, [-from[0], from[1]]), ...mirror];
}

function minDistance(from, to) {
  let best = Infinity;
  for (const [z, r] of from) for (const poly of to) for (let i = 1; i < poly.length; i++) {
    const [z0, r0] = poly[i - 1], [z1, r1] = poly[i], dz = z1 - z0, dr = r1 - r0;
    const k = Math.max(0, Math.min(1, ((z - z0) * dz + (r - r0) * dr) / (dz * dz + dr * dr || 1)));
    best = Math.min(best, Math.hypot(z - z0 - k * dz, r - r0 - k * dr));
  }
  return best;
}

const pts = s => s.filter(Boolean).flatMap(x => sample([x], 0.05)[0].map(q => q.p));
const refine = (a, b) => Array.from({ length: 41 }, (_, i) => [a[0] + (b[0] - a[0]) * i / 40, a[1] + (b[1] - a[1]) * i / 40]);

/** 杯壳最薄处：线槽一侧的轮廓到背面轮廓的最短距离。 */
function shellWall(c) {
  const groove = [...pts([c.rootL.arc, c.rootR.arc]), ...refine(c.rootL.to, c.rootR.from),
    ...refine(c.rootR.to, c.rimRi.from), ...refine(c.rootL.from, c.rimLi.to)];
  const back = [[c.rimRo.to, ...pts([c.backR.arc]), c.backR.to, c.webRo.from],
    [c.webLo.to, c.backL.from, ...pts([c.backL.arc]), c.rimLo.from]];
  return minDistance(groove, back);
}

/** 计算一个线杯。尺寸互相冲突时 ok=false，errors 说明原因。 */
export function evaluate(params) {
  const p = { ...DEFAULTS, ...params }, errors = [], warnings = [];
  const Rf = p.D / 2, Rb = p.d / 2, Ri = Rb - p.tWall, Rh = p.hubD / 2, Rs = p.shaftD / 2;
  const tan = Math.tan(rad(p.taper));
  const zIn = p.W / 2 - p.tFlange - (Rf - Rb) * tan; // 槽底转角的半宽
  const zOut = p.W / 2 - (Rf - Ri) * tan;            // 背面转角的半宽
  const w0 = p.webZ - p.tWeb / 2, w1 = p.webZ + p.tWeb / 2;
  const fail = m => errors.push(m);
  if (Rf - p.rimGap - Rb < 0.2 - EPS) fail('线槽太浅：底径加上留边已经接近外径。');
  if (zIn < 2 - EPS) fail('线槽太窄：请加大总宽，或减小侧边厚度和倾角。');
  if (Rh - Rs < 0.5 - EPS) fail('轮毂太薄：轮毂外径至少要比轴径大 1 mm。');
  if (Ri - Rh < 1 - EPS) fail('底径太小，轮毂放不进线杯内部。');
  if (Math.max(Math.abs(w0), Math.abs(w1)) > zOut - 0.3 + EPS) fail('腹板超出了线杯宽度，请往中间移。');
  if (p.hubL < p.tWeb + 0.2 - EPS) fail('轮毂长度必须大于腹板厚度。');
  if (errors.length) return { ok: false, errors, warnings, params: p };

  const h0 = p.webZ - p.hubL / 2, h1 = p.webZ + p.hubL / 2;
  const V = (id, z, r, R = 0) => ({ id, p: [z, r], R });
  const outline = rBack => filletPolygon([
    V('rimLo', -p.W / 2, Rf, p.rRim), V('rimLi', -(p.W / 2 - p.tFlange), Rf, p.rRim),
    V('rootL', -zIn, Rb, p.rRoot), V('rootR', zIn, Rb, p.rRoot),
    V('rimRi', p.W / 2 - p.tFlange, Rf, p.rRim), V('rimRo', p.W / 2, Rf, p.rRim),
    V('backR', zOut, Ri, rBack), V('webRo', w1, Ri, p.rWeb), V('webRi', w1, Rh, p.rWeb),
    V('hubR', h1, Rh), V('boreR', h1, Rs), V('boreL', h0, Rs), V('hubL', h0, Rh),
    V('webLi', w0, Rh, p.rWeb), V('webLo', w0, Ri, p.rWeb), V('backL', -zOut, Ri, rBack),
  ]);
  // 背面 R 角太大会把转角削薄，甚至切穿槽底：限制到转角不比两侧的壁更薄
  let shape = outline(p.rBack), shell = shellWall(shape.corners);
  const wanted = 0.995 * Math.min(p.tWall, p.tFlange * Math.cos(rad(p.taper)));
  let backLimited = false;
  if (shell < wanted || selfIntersects(shape.segments)) {
    let lo = 0, hi = p.rBack;
    for (let i = 0; i < 14; i++) {
      const m = (lo + hi) / 2, s = outline(m);
      if (shellWall(s.corners) >= wanted && !selfIntersects(s.segments)) lo = m; else hi = m;
    }
    shape = outline(lo); shell = shellWall(shape.corners); backLimited = true;
  }
  const { segments, corners: c } = shape;
  if (selfIntersects(segments)) return { ok: false, errors: ['这组尺寸会让线杯轮廓自相交，请减小 R 角或加大壁厚。'], warnings, params: p };
  const used = {
    rRoot: c.rootR.R, rRim: Math.min(c.rimRi.R, c.rimRo.R), rBack: Math.min(c.backL.R, c.backR.R),
    rWeb: Math.min(c.webRo.R, c.webRi.R, c.webLo.R, c.webLi.R),
  };
  for (const [k, name] of [['rRoot', '槽底 R 角'], ['rRim', '边缘 R 角'], ['rBack', '背面 R 角'], ['rWeb', '腹板 R 角']])
    if (used[k] < p[k] - 1e-3) warnings.push(k === 'rBack' && backLimited
      ? `背面 R 角用 ${p[k]} mm 会把转角削薄，已按 ${used[k].toFixed(2)} mm 计算。`
      : `${name}放不下 ${p[k]} mm，已按 ${used[k].toFixed(2)} mm 计算。`);

  const body = revolve(segments);

  // 杯壁孔：只打在壁厚均匀的平直段，避开腹板和 R 角
  const flatR = Math.min(c.rootR.from[0], c.backR.to[0]), flatL = Math.max(c.rootL.to[0], c.backL.from[0]);
  const a = p.holeD / 2, rows = [];
  let holeN = 0;
  if (p.holeN > 0 && p.holeRows > 0) {
    const pitch = 2 * Math.asin(Math.min(1, a / Ri)) * Ri + MIN_LIGAMENT;
    holeN = Math.min(p.holeN, Math.floor(2 * Math.PI * Ri / pitch));
    if (holeN < p.holeN) warnings.push(`杯壁一圈最多放 ${holeN} 个 ${p.holeD} mm 的孔，已按 ${holeN} 个计算。`);
    for (const [lo, hi] of [[flatL, Math.min(flatR, c.webLo.to[0])], [Math.max(flatL, c.webRo.from[0]), flatR]]) {
      const len = hi - lo;
      const n = Math.max(0, Math.min(p.holeRows, Math.floor((len - MIN_LIGAMENT) / (p.holeD + MIN_LIGAMENT) + 1e-9)));
      const gap = (len - n * p.holeD) / (n + 1);
      for (let i = 0; i < n; i++) rows.push({ z: lo + gap * (i + 1) + p.holeD * (i + 0.5), phase: 0 });
    }
    rows.forEach((r, i) => { if (p.stagger && i % 2) r.phase = Math.PI / holeN; });
    if (rows.length < 2 * p.holeRows) warnings.push(`杯壁平直段放不下两侧各 ${p.holeRows} 排孔，实际左 ${rows.filter(r => r.z < p.webZ).length} 排、右 ${rows.filter(r => r.z > p.webZ).length} 排。`);
    if (!rows.length) holeN = 0;
  }
  if (holeN === 1) warnings.push('一圈只有 1 个孔会让线杯偏心，请至少打 2 个。');
  const one = radialHole(a, Ri, Rb), nHoles = holeN * rows.length;

  // 腹板：打孔（均布在轮毂和杯壁之间的中线上），或只留几根柱子
  const wLo = Math.max(c.webRi.from[1], c.webLi.to[1]), wHi = Math.min(c.webRo.to[1], c.webLo.from[1]);
  const web = { style: p.webStyle, r: (wLo + wHi) / 2, a: 0, n: 0 };
  if (p.webStyle === 'posts') {
    const w = roundedWindow(wLo, wHi, p.postN, p.postW, p.postR);
    if (!w) warnings.push('腹板放不下这么多或这么宽的柱子，暂按实心腹板计算。请减少柱子数量或宽度。');
    else {
      Object.assign(web, w);
      if (w.rc < p.postR - 1e-3) warnings.push(`柱子根部 R 角放不下 ${p.postR} mm，已按 ${w.rc.toFixed(2)} mm 计算。`);
    }
  } else if (p.webHoleN > 0 && p.webHoleD > 0) {
    const dMax = wHi - wLo - 2 * MIN_LIGAMENT, dUse = Math.min(p.webHoleD, dMax);
    if (dUse < 0.5) warnings.push('腹板太窄，放不下减重孔。');
    else {
      if (dUse < p.webHoleD) warnings.push(`腹板孔最大 ${dUse.toFixed(1)} mm，已按这个尺寸计算。`);
      web.a = dUse / 2;
      const nMax = Math.floor(Math.PI / Math.asin(Math.min(1, (dUse + MIN_LIGAMENT) / (2 * web.r))));
      web.n = Math.min(p.webHoleN, nMax);
      if (web.n < p.webHoleN) warnings.push(`腹板最多放 ${web.n} 个孔，已按 ${web.n} 个计算。`);
    }
  }
  if (web.n === 1) warnings.push('腹板只有 1 个孔会让线杯偏心，请至少打 2 个。');
  // 腹板去掉的体积和 ∫r²dV
  let webV = web.n * Math.PI * web.a ** 2 * p.tWeb, webI = webV * (web.r ** 2 + web.a ** 2 / 2);
  if (web.style === 'posts') {
    const m = web.n ? windowMoments(web) : { A: 0, I: 0 };
    webV = web.n * m.A * p.tWeb; webI = web.n * m.I * p.tWeb;
  }

  // mm³·g/cm³ → g 要乘 1e-3；mm⁵·g/cm³ → g·cm² 要乘 1e-5
  const rho = MATERIALS[p.material].rho;
  const volume = body.V - nHoles * one.V - webV;
  const inertia5 = body.I - nHoles * one.I - webI;
  const cup = { mass: volume * rho * 1e-3, J: inertia5 * rho * 1e-5 };
  const shaftV = Math.PI * Rs * Rs * p.shaftL;
  const shaft = { mass: shaftV * SHAFT_RHO * 1e-3, J: shaftV * Rs * Rs / 2 * SHAFT_RHO * 1e-5 };

  // 鱼线：绕线区体积 × 填充系数 = 线本身的体积
  const rFill = Rf - p.rimGap;
  const region = lineRegion(c.rootR, c.rimRi, rFill);
  const wound = revolve(region), lineRho = LINES[p.lineType].rho;
  const lineOut = {
    length: wound.V * p.packing / (Math.PI * p.lineD ** 2 / 4) * 1e-3,
    mass: wound.V * p.packing * lineRho * 1e-3,
    J: wound.I * p.packing * lineRho * 1e-5,
  };

  // 最薄壁厚（孔边材料另由 MIN_LIGAMENT 保证）
  const walls = { shell, web: p.tWeb, hub: Rh - Rs }, minWall = Math.min(shell, walls.web, walls.hub);
  if (minWall < 0.4 - EPS) warnings.push(`最薄处只有 ${minWall.toFixed(2)} mm，加工和强度都有风险。`);

  return {
    ok: true, errors, warnings, params: p, used, volume, minWall, walls,
    cup, shaft, line: lineOut,
    empty: { mass: cup.mass + shaft.mass, J: cup.J + shaft.J },
    full: { mass: cup.mass + shaft.mass + lineOut.mass, J: cup.J + shaft.J + lineOut.J },
    geom: { segments, corners: c, region, Rf, Rb, Ri, Rs, rFill, zIn, zOut, w0, w1,
      holes: { a, n: holeN, rows }, web },
  };
}

/**
 * 在 dMin 到 dMax 之间反求底径，使线容量等于 target 米。其他尺寸不变。
 * 返回 {d, length, reached}；做不到时给出最接近的底径，reached=false。
 */
export function solveBarrel(params, target, dMin = 14, dMax = 42) {
  // 线容量与背面 R 角和打孔无关，去掉它们可以算得更快
  const at = d => { const r = evaluate({ ...params, d, rBack: 0, holeN: 0, webStyle: 'holes', webHoleN: 0 }); return r.ok ? r.line.length : null; };
  // 除了等距的点，还加上约束给出的上下界，这样很窄的可行范围也不会漏掉
  const p = { ...DEFAULTS, ...params }, ds = [dMax, p.d, p.D - 2 * p.rimGap - 0.4, p.hubD + 2 + 2 * p.tWall];
  for (let d = dMin; d < dMax; d += 0.5) ds.push(d);
  const grid = [...new Set(ds)].filter(d => d >= dMin && d <= dMax).sort((a, b) => a - b).map(d => [d, at(d)]);
  const i0 = grid.findIndex(g => g[1] !== null), i1 = grid.findLastIndex(g => g[1] !== null);
  if (i0 < 0) return null;
  // 可行范围的边界一般不在网格点上，二分找准
  const edge = (good, bad) => {
    for (let k = 0; k < 20; k++) { const m = (good + bad) / 2; if (at(m) === null) bad = m; else good = m; }
    return [good, at(good)];
  };
  const list = grid.slice(i0, i1 + 1).filter(g => g[1] !== null);
  if (i0 > 0) list.unshift(edge(grid[i0][0], grid[i0 - 1][0]));
  if (i1 < grid.length - 1) list.push(edge(grid[i1][0], grid[i1 + 1][0]));
  const result = ([d, length]) => ({ d, length, reached: Math.abs(length - target) < 0.01 });
  if (target >= list[0][1]) return result(list[0]);
  if (target <= list.at(-1)[1]) return result(list.at(-1));
  const i = list.findIndex(g => g[1] <= target);
  let lo = list[i - 1][0], hi = list[i][0];
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if ((at(m) ?? 0) > target) lo = m; else hi = m; }
  return result([lo, at(lo)]);
}

/** 线号 → 近似线径：1 号按 0.165 mm，截面积与号数成正比。 */
export const gaugeToDiameter = n => 0.165 * Math.sqrt(n);
export const diameterToGauge = d => (d / 0.165) ** 2;
