import test from 'node:test';
import assert from 'node:assert/strict';
import { arc, filletPolygon, line, revolve } from '../src/core/contour.js';
import { DEFAULTS, evaluate, radialHole, solveBarrel } from '../src/core/spool.js';

const PI = Math.PI;
const close = (a, b, rel = 1e-6, abs = 1e-9) =>
  assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.abs(b)), `期望 ${b}，实际 ${a}`);

// 固定种子的伪随机数（mulberry32）
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 手算：矩形截面 (z 从 -h/2 到 h/2，r 从 r 到 R) 绕 z 轴
function rectSegments(h, r, R) {
  return [
    line([-h / 2, R], [h / 2, R]),
    line([h / 2, R], [h / 2, r]),
    line([h / 2, r], [-h / 2, r]),
    line([-h / 2, r], [-h / 2, R]),
  ];
}

test('revolve：矩形截面圆筒的体积与惯量', () => {
  const h = 10, r = 3, R = 7;
  const { V, I } = revolve(rectSegments(h, r, R));
  close(V, PI * (R * R - r * r) * h, 1e-9);
  close(I, PI / 2 * (R ** 4 - r ** 4) * h, 1e-9);
});

test('revolve：半圆截面绕轴旋转成球', () => {
  const R = 5;
  // 半圆：z 从 -R 到 R，r = sqrt(R² - z²)，走向上边向右
  const segs = [
    arc(0, 0, R, PI, 0),          // 上半圆，从 (-R,0) 到 (R,0)，角度递减
    line([R, 0], [-R, 0]),        // 底边回到起点
  ];
  const { V, I } = revolve(segs);
  close(V, 4 / 3 * PI * R ** 3, 1e-8);
  close(I, 8 / 15 * PI * R ** 5, 1e-8);
});

test('filletPolygon：正方形截面四角倒圆，面积 a²-(4-π)R²', () => {
  const a = 10, R = 1.5;
  const verts = [
    { id: 'a', p: [0, a], R }, // 上边向右，走向与 revolve 的约定一致
    { id: 'b', p: [a, a], R },
    { id: 'c', p: [a, 0], R },
    { id: 'd', p: [0, 0], R },
  ];
  const { segments, corners } = filletPolygon(verts);
  for (const k of ['a', 'b', 'c', 'd']) close(corners[k].R, R, 1e-9);
  // 用 Pappus 定理：把截面放在 r 从 r0 到 r0+a，绕 z 轴旋转
  // 体积 = 2π * 形心半径 * 面积；形心半径 = r0 + a/2（对称）
  const r0 = 20;
  const shifted = segments.map(s => s.type === 'line'
    ? line([s.a[0], s.a[1] + r0], [s.b[0], s.b[1] + r0])
    : arc(s.cz, s.cr + r0, s.R, s.a0, s.a1));
  const { V } = revolve(shifted);
  const area = a * a - (4 - PI) * R * R;
  close(V, 2 * PI * (r0 + a / 2) * area, 1e-7);
});

test('filletPolygon：R 过大时自动缩小而不报错', () => {
  const a = 10;
  const verts = [
    { id: 'a', p: [0, 0], R: 100 },
    { id: 'b', p: [a, 0], R: 100 },
    { id: 'c', p: [a, a], R: 100 },
    { id: 'd', p: [0, a], R: 100 },
  ];
  const { corners } = filletPolygon(verts);
  for (const k of ['a', 'b', 'c', 'd']) {
    assert.ok(corners[k].R > 0 && corners[k].R <= 100);
    assert.ok(Number.isFinite(corners[k].R));
  }
  // 相邻圆角切线长之和不超过边长
  const keys = ['a', 'b', 'c', 'd'];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    assert.ok(corners[keys[i]].T + corners[keys[j]].T <= a + 1e-9);
  }
});

// 无倒角、无孔的基准参数
const plain = {
  taper: 0, rRoot: 0, rRim: 0, rBack: 0, rWeb: 0,
  holeN: 0, webHoleN: 0,
};

test('evaluate：无倒角无孔时重量与惯量等于若干圆筒之和', () => {
  const p = { ...DEFAULTS, ...plain };
  const r = evaluate(p);
  assert.equal(r.ok, true);
  const Rf = p.D / 2, Rb = p.d / 2, Ri = Rb - p.tWall, Rh = p.hubD / 2, Rs = p.shaftD / 2;
  const zIn = p.W / 2 - p.tFlange;   // taper=0
  assert.ok(zIn > p.tWeb / 2 && p.hubL > p.tWeb);

  // 各圆筒：体积 π(R²-r²)h，∫r²dV = π/2(R⁴-r⁴)h
  const cyl = (r1, r2, h) => ({
    V: PI * (r2 * r2 - r1 * r1) * h,
    I: PI / 2 * (r2 ** 4 - r1 ** 4) * h,
  });
  // 侧边两片：从 ±(W/2 - tFlange) 到 ±W/2，r 从 Ri 到 Rf（含与杯壁相接的一圈）
  const flange = cyl(Ri, Rf, p.tFlange);
  // 杯壁：从 -zIn 到 zIn，r 从 Ri 到 Rb
  const wall = cyl(Ri, Rb, 2 * zIn);
  // 腹板：从 w0 到 w1，r 从 Rh 到 Ri
  const web = cyl(Rh, Ri, p.tWeb);
  // 轮毂：从 h0 到 h1，r 从 Rs 到 Rh
  const hub = cyl(Rs, Rh, p.hubL);

  const Vtot = 2 * flange.V + wall.V + web.V + hub.V;
  const Itot = 2 * flange.I + wall.I + web.I + hub.I;
  const rho = 2.81; // al7075
  close(r.cup.mass, Vtot * rho * 1e-3, 1e-7);
  close(r.cup.J, Itot * rho * 1e-5, 1e-7);
});

test('evaluate：无倒角时线容量等于 π(rFill²-Rb²)·槽宽·packing/(π·lineD²/4)', () => {
  const p = { ...DEFAULTS, ...plain };
  const r = evaluate(p);
  assert.equal(r.ok, true);
  const Rf = p.D / 2, Rb = p.d / 2;
  const rFill = Rf - p.rimGap;
  const zIn = p.W / 2 - p.tFlange; // taper=0，槽底半宽
  const slotWidth = 2 * zIn;
  const expected = PI * (rFill * rFill - Rb * Rb) * slotWidth * p.packing / (PI * p.lineD ** 2 / 4) * 1e-3;
  close(r.line.length, expected, 1e-7);
});

test('radialHole：孔很小时体积约等于 πa²·壁厚', () => {
  const a = 0.05, ri = 10, ro = 10.7;
  const { V } = radialHole(a, ri, ro);
  const approx = PI * a * a * (ro - ri);
  close(V, approx, 1e-3);
});

test('密度换材料时重量和惯量按比例变化', () => {
  const p = { ...DEFAULTS, ...plain };
  const a = evaluate({ ...p, material: 'al7075' });
  const b = evaluate({ ...p, material: 'ti' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const ratio = 4.43 / 2.81;
  close(b.cup.mass / a.cup.mass, ratio, 1e-9);
  close(b.cup.J / a.cup.J, ratio, 1e-9);
});

test('左右移动腹板（webZ 取正负）惯量相同', () => {
  const base = { ...DEFAULTS, ...plain };
  const pos = evaluate({ ...base, webZ: 2 });
  const neg = evaluate({ ...base, webZ: -2 });
  assert.equal(pos.ok, true);
  assert.equal(neg.ok, true);
  close(pos.cup.J, neg.cup.J, 1e-9);
  close(pos.cup.mass, neg.cup.mass, 1e-9);
});

test('solveBarrel：底径代回后线容量等于目标', () => {
  const p = { ...DEFAULTS, ...plain };
  const target = 80;
  const sol = solveBarrel(p, target);
  assert.ok(sol);
  assert.equal(sol.reached, true);
  const r = evaluate({ ...p, d: sol.d });
  assert.equal(r.ok, true);
  close(r.line.length, target, 1e-4);
});

test('solveBarrel：目标过大时 reached 为 false', () => {
  const p = { ...DEFAULTS, ...plain };
  const sol = solveBarrel(p, 1e9);
  assert.ok(sol);
  assert.equal(sol.reached, false);
});

test('互相矛盾的尺寸返回 ok:false 且 errors 非空', () => {
  const r = evaluate({ ...DEFAULTS, D: 10, d: 9.5, hubD: 9, shaftD: 8 });
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length > 0);
});

test('随机 300 组参数：ok 的结果为有限正数，满线惯量大于空杯惯量', () => {
  const rand = rng(20240607);
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const mats = ['al7075', 'al6061', 'mg', 'ti'];
  const lines = ['pe', 'nylon', 'fc'];
  let okCount = 0;
  for (let i = 0; i < 300; i++) {
    const D = 20 + rand() * 40;
    const params = {
      D,
      W: 10 + rand() * 30,
      d: D * (0.5 + rand() * 0.35),
      tFlange: 0.3 + rand() * 2,
      tWall: 0.3 + rand() * 2,
      tWeb: 0.3 + rand() * 2,
      taper: rand() * 15,
      rRoot: rand() * 3,
      rRim: rand() * 2,
      rBack: rand() * 3,
      rWeb: rand() * 2,
      holeD: 0.5 + rand() * 5,
      holeN: Math.floor(rand() * 20),
      holeRows: Math.floor(rand() * 3),
      stagger: rand() < 0.5,
      webHoleD: rand() * 6,
      webHoleN: Math.floor(rand() * 8),
      webZ: (rand() - 0.5) * 6,
      hubD: 4 + rand() * 10,
      hubL: 3 + rand() * 12,
      shaftD: 2 + rand() * 4,
      shaftL: 20 + rand() * 40,
      material: pick(mats),
      lineType: pick(lines),
      lineD: 0.1 + rand() * 0.4,
      packing: 0.5 + rand() * 0.4,
      rimGap: 0.2 + rand() * 2,
    };
    const r = evaluate(params);
    if (!r.ok) continue;
    okCount++;
    for (const v of [r.cup.mass, r.cup.J, r.line.length, r.line.mass, r.line.J,
      r.empty.mass, r.empty.J, r.full.mass, r.full.J]) {
      assert.ok(Number.isFinite(v) && v > 0, `非有限正数：${v}`);
    }
    assert.ok(r.full.J > r.empty.J, '满线惯量应大于空杯惯量');
  }
  assert.ok(okCount > 0, '随机样本中应有至少一组有效结果');
});
