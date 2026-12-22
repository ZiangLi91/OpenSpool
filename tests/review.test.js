// 针对代码审查发现的问题的回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { selfIntersects } from '../src/core/contour.js';
import { DEFAULTS, MIN_LIGAMENT, evaluate, solveBarrel } from '../src/core/spool.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `期望 ${b}，实际 ${a}`);

/** 用细分矩形独立积分线容量：按真实轮廓（侧边直线、槽底和边缘 R 角）求每个半径处的槽宽。 */
function capacityByStrips(r) {
  const { corners: c, Rb, rFill } = r.geom, p = r.params, N = 20000, h = (rFill - Rb) / N;
  const A = c.rootR.arc, B = c.rimRi.arc, a = c.rootR.to, b = c.rimRi.from;
  let V = 0;
  for (let i = 0; i < N; i++) {
    const q = Rb + (i + 0.5) * h;
    let z;
    if (A && q < a[1]) z = A.cz + Math.sqrt(Math.max(0, A.R ** 2 - (q - A.cr) ** 2));
    else if (B && q > b[1]) z = B.cz - Math.sqrt(Math.max(0, B.R ** 2 - (q - B.cr) ** 2));
    else z = a[0] + (b[0] - a[0]) * (q - a[1]) / (b[1] - a[1]);
    V += 2 * Math.PI * q * 2 * z * h;
  }
  return V * p.packing / (Math.PI * p.lineD ** 2 / 4) * 1e-3;
}

test('背面 R 角过大时自动限制，不会切穿槽底', () => {
  const r = evaluate({ taper: 0, rRoot: 0, rBack: 3, rRim: 0 });
  assert.ok(r.ok && r.used.rBack < 3 && r.warnings.length > 0);
  assert.ok(!selfIntersects(r.geom.segments));
  assert.ok(r.walls.shell >= 0.99 * DEFAULTS.tWall);
});

test('自相交检查能识别交叉的轮廓', () => {
  const L = (a, b) => ({ type: 'line', a, b });
  assert.equal(selfIntersects([L([0, 0], [2, 2]), L([2, 2], [2, 0]), L([2, 0], [0, 2]), L([0, 2], [0, 0])]), true);
  assert.equal(selfIntersects([L([0, 2], [2, 2]), L([2, 2], [2, 0]), L([2, 0], [0, 0]), L([0, 0], [0, 2])]), false);
});

test('对称的输入得到对称的 R 角，线容量与独立积分一致', () => {
  const r = evaluate({ d: 31, tFlange: 0.4, rRim: 1, rRoot: 1, taper: 0, rBack: 0 });
  near(r.geom.corners.rootL.R, r.geom.corners.rootR.R, 1e-12);
  near(r.line.length, capacityByStrips(r), 1e-3);
});

test('线面高到边缘 R 角时仍按真实轮廓算容量', () => {
  const r = evaluate({ rRim: 1, tFlange: 2.5, rimGap: 0.3, taper: 0 });
  near(r.line.length, 104.671196, 1e-3);
});

test('solveBarrel：不越出底径范围，边界附近的目标也能求到', () => {
  const top = solveBarrel(DEFAULTS, 310);
  assert.equal(top.d, 14); assert.equal(top.reached, false);
  const low = solveBarrel(DEFAULTS, 10);
  assert.equal(low.reached, true); near(low.length, 10, 0.01);
});

test('最薄壁厚包括腹板和轮毂', () => {
  assert.equal(evaluate({ taper: 0, tWall: 2, tFlange: 2, rBack: 0, tWeb: 0.5 }).minWall, 0.5);
});

test('恰好满足约束的尺寸不会因浮点误差被拒绝', () => assert.equal(evaluate({ d: 31.6 }).ok, true));

test('在界面允许的范围内随机抽样：轮廓、孔位和容量都合理', () => {
  let s = 12345;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32;
  // 三成取极值，更容易碰到边界
  const pick = (a, b) => { const k = rnd(); return k < 0.15 ? a : k < 0.3 ? b : a + (b - a) * rnd(); };
  let ok = 0;
  for (let i = 0; i < 2500; i++) {
    const p = { D: pick(26, 44), W: pick(16, 32), d: pick(14, 42), tFlange: pick(0.4, 2.5), tWall: pick(0.3, 2.5), tWeb: pick(0.5, 3),
      taper: pick(0, 20), rRoot: pick(0, 6), rRim: pick(0, 1), rBack: pick(0, 6), rWeb: pick(0, 3), holeD: pick(1, 6),
      holeN: Math.round(pick(0, 40)), holeRows: Math.round(pick(0, 4)), webHoleD: pick(1, 10), webHoleN: Math.round(pick(0, 12)),
      webZ: pick(-10, 10), hubD: pick(4, 14), hubL: pick(2, 20), shaftD: pick(1.5, 6), lineD: pick(0.06, 0.5), rimGap: pick(0.3, 4) };
    const r = evaluate(p);
    if (!r.ok) { assert.ok(r.errors.length); continue; }
    ok++;
    const g = r.geom, c = g.corners, tag = JSON.stringify(p);
    for (const v of [r.cup.mass, r.cup.J, r.line.length, r.line.J, r.minWall]) assert.ok(Number.isFinite(v) && v > 0, tag);
    assert.ok(!selfIntersects(g.segments), `自相交 ${tag}`);
    const lo = Math.max(c.rootL.to[0], c.backL.from[0]) + MIN_LIGAMENT - 1e-6, hi = Math.min(c.rootR.from[0], c.backR.to[0]) - MIN_LIGAMENT + 1e-6;
    for (const w of g.holes.rows) {
      assert.ok(w.z - g.holes.a >= lo && w.z + g.holes.a <= hi, `孔越过平直段 ${tag}`);
      assert.ok(w.z + g.holes.a < g.w0 || w.z - g.holes.a > g.w1, `孔打到腹板 ${tag}`);
    }
    if (i % 25 === 0) near(r.line.length / capacityByStrips(r), 1, 1e-4);
  }
  assert.ok(ok > 200, `有效样本只有 ${ok} 组`);
});

test('solveBarrel：可行底径只有一个值时也能找到', () => {
  const s = solveBarrel({ D: 26, rimGap: 4, hubD: 14, tWall: 0.8 }, 12);
  near(s.d, 17.6, 1e-6); near(s.length, 4.822, 1e-3); assert.equal(s.reached, false);
});

test('只有一个孔时提示偏心', () => {
  assert.ok(evaluate({ holeN: 1 }).warnings.some(w => w.includes('偏心')));
});
