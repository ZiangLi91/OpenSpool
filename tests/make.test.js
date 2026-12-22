import test from 'node:test';
import assert from 'node:assert/strict';
import { roundedWindow, windowContour, windowMoments, inWindow } from '../src/core/web.js';
import { evaluate, DEFAULTS } from '../src/core/spool.js';
import { MACHINES, post } from '../src/cam/machines.js';
import { makePrograms } from '../src/cam/paths.js';
import { verify, parse } from '../src/cam/verify.js';
import { drawingSheet, sheetToSVG, sheetToDXF } from '../src/cad/sheet.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 期望 ${b}，实际 ${a}`);

// 用 inWindow 做极坐标网格积分，独立求窗口面积
function areaByGrid(win, N = 2000, M = 2000) {
  const { ra, rb } = win;
  const dr = (rb - ra) / N, dphi = 2 * Math.PI / M;
  let A = 0;
  for (let i = 0; i < N; i++) {
    const r = ra + (i + 0.5) * dr;
    for (let j = 0; j < M; j++) {
      const phi = (j + 0.5) * dphi;
      if (inWindow(win, r, phi)) A += r * dr * dphi;
    }
  }
  return A;
}

test('柱子式腹板：windowMoments 面积与极坐标网格积分一致', () => {
  const win = roundedWindow(10, 14, 5, 2.5, 1);
  assert.ok(win, '默认参数应能放下窗口');
  const A = windowMoments(win).A * win.n;
  const grid = areaByGrid(win, 600, 1200);
  assert.ok(A > 0);
  assert.ok(Math.abs(A - grid) / grid < 0.005, `面积 ${A} 与网格积分 ${grid} 相差超过 0.5%`);
});

test('柱子式腹板：windowContour 首尾相接且为逆时针', () => {
  const win = roundedWindow(10, 14, 5, 2.5, 1);
  const segs = windowContour(win);
  assert.ok(segs.length > 0);
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i].b, b = segs[(i + 1) % segs.length].a;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6, `第 ${i} 段与下一段未首尾相接`);
  }
  // 逆时针：有向面积（鞋带公式）为正
  let area2 = 0;
  for (const s of segs) {
    if (s.type === 'line') {
      area2 += s.a[0] * s.b[1] - s.b[0] * s.a[1];
    } else {
      // 圆弧用采样近似
      const n = 64;
      for (let k = 0; k < n; k++) {
        const t0 = s.a0 + (s.a1 - s.a0) * k / n, t1 = s.a0 + (s.a1 - s.a0) * (k + 1) / n;
        const x0 = s.cz + s.R * Math.cos(t0), y0 = s.cr + s.R * Math.sin(t0);
        const x1 = s.cz + s.R * Math.cos(t1), y1 = s.cr + s.R * Math.sin(t1);
        area2 += x0 * y1 - x1 * y0;
      }
    }
  }
  assert.ok(area2 > 0, `轮廓应为逆时针，有向面积 ${area2}`);
});

test('柱子式腹板：偏移后面积变小', () => {
  const win = roundedWindow(10, 14, 5, 2.5, 1);
  const A0 = windowMoments(win).A;
  const off = windowContour(win, 0.5);
  assert.ok(off, '偏移 0.5 应仍能生成轮廓');
  // 用偏移后的轮廓直接积分面积
  let A1 = 0;
  for (const s of off) {
    if (s.type === 'line') {
      A1 += (s.b[0] - s.a[0]) * (s.a[1] + s.b[1]) / 2;
    } else {
      const n = 64;
      for (let k = 0; k < n; k++) {
        const t0 = s.a0 + (s.a1 - s.a0) * k / n, t1 = s.a0 + (s.a1 - s.a0) * (k + 1) / n;
        const x0 = s.cz + s.R * Math.cos(t0), y0 = s.cr + s.R * Math.sin(t0);
        const x1 = s.cz + s.R * Math.cos(t1), y1 = s.cr + s.R * Math.sin(t1);
        A1 += (x1 - x0) * (y0 + y1) / 2;
      }
    }
  }
  A1 = -A1; // 逆时针轮廓的 ∫y dx 为负
  assert.ok(A1 > 0 && A1 < A0, `偏移后面积 ${A1} 应小于原面积 ${A0}`);
});

test('柱子式腹板：放不下时 roundedWindow 返回 null', () => {
  assert.equal(roundedWindow(10, 14, 5, 100, 1), null);
  assert.equal(roundedWindow(10, 10.5, 5, 2.5, 1), null);
  assert.equal(roundedWindow(10, 14, 1, 2.5, 1), null);
});

test('evaluate({webStyle:"posts"}) 成功，且与 holes 重量不同', () => {
  const holes = evaluate({ webStyle: 'holes' });
  const posts = evaluate({ webStyle: 'posts' });
  assert.ok(holes.ok);
  assert.ok(posts.ok);
  assert.ok(posts.geom.web.style === 'posts');
  assert.ok(posts.geom.web.n > 0, '应生成柱子窗口');
  assert.notEqual(posts.cup.mass, holes.cup.mass);
});

test('makePrograms 对默认参数和 posts 都返回 1001 到 1004 的程序', () => {
  for (const params of [DEFAULTS, { ...DEFAULTS, webStyle: 'posts' }]) {
    const r = evaluate(params);
    assert.ok(r.ok);
    const { programs } = makePrograms(r);
    const nums = programs.map(p => p.number).sort((a, b) => a - b);
    assert.deepEqual(nums, [1001, 1002, 1003, 1004]);
  }
});

test('每种 MACHINES 方言都能 post 并 verify 通过；heidenhain 车削返回 null', () => {
  const r = evaluate(DEFAULTS);
  const { programs, setup } = makePrograms(r);
  const dialects = new Set();
  for (const m of Object.values(MACHINES)) for (const [, [name, dialect]] of Object.entries(m.controls)) dialects.add(dialect);
  assert.ok(dialects.size > 0);
  for (const dialect of dialects) {
    for (const program of programs) {
      const out = post(program, dialect, setup);
      if (program.kind === 'lathe' && dialect === 'heidenhain') {
        assert.equal(out, null);
        continue;
      }
      assert.ok(out && typeof out.text === 'string' && out.text.length > 0, `${dialect} ${program.number} 应写出文本`);
      const results = verify(program, out.text, r);
      for (const q of results) assert.ok(q.ok, `${dialect} ${program.number} ${q.op} 验算不通过: ${JSON.stringify(q)}`);
    }
  }
});

test('故意改小 fanuc 线槽程序 T05 精加工最小 X 后 verify 不通过', () => {
  const r = evaluate(DEFAULTS);
  const { programs, setup } = makePrograms(r);
  const lathe = programs.find(p => p.number === 1001);
  const out = post(lathe, 'fanuc', setup);
  assert.ok(out && out.text);
  const lines = out.text.split(/\r?\n/);
  // 找到 T05 工步
  const t05 = lines.findIndex(l => /^T05/.test(l));
  assert.ok(t05 >= 0, '应找到 T05 工步');
  // 找到 T05 之后、下一个 T 工步之前的 G1 行，取 X 最小者（精加工最深）
  let end = lines.length;
  for (let i = t05 + 1; i < lines.length; i++) if (/^T\d+/.test(lines[i])) { end = i; break; }
  let minIdx = -1, minX = Infinity;
  for (let i = t05; i < end; i++) {
    const m = lines[i].match(/G1\b.*X([+-]?\d+\.?\d*)/);
    if (m) { const x = +m[1]; if (x < minX) { minX = x; minIdx = i; } }
  }
  assert.ok(minIdx >= 0, '应找到 T05 的 G1 行');
  // 改小 0.4（直径值）
  const newX = (minX - 0.4).toFixed(3);
  lines[minIdx] = lines[minIdx].replace(/X[+-]?\d+\.?\d*/, `X${newX}`);
  const modified = lines.join('\r\n') + '\r\n';
  const results = verify(lathe, modified, r);
  assert.ok(results.some(q => !q.ok), '改小切槽深度后应验算不通过');
});

test('DXF：SECTION/ENDSEC 成对、以 EOF 结尾、只含 ASCII', () => {
  const r = evaluate(DEFAULTS);
  const sheet = drawingSheet(r);
  const dxf = sheetToDXF(sheet);
  const secs = (dxf.match(/^SECTION$/gm) || []).length;
  const ends = (dxf.match(/^ENDSEC$/gm) || []).length;
  assert.equal(secs, ends);
  assert.ok(secs > 0);
  assert.ok(/^EOF\s*$/m.test(dxf), '应以 EOF 结尾');
  assert.ok(/^[\x00-\x7F]*$/.test(dxf), 'DXF 应只含 ASCII');
});

test('SVG 含 "⌀34"；图纸比例合理', () => {
  const r = evaluate(DEFAULTS);
  const sheet = drawingSheet(r);
  const svg = sheetToSVG(sheet);
  assert.ok(svg.includes('⌀34'), 'SVG 应含 "⌀34"');
  assert.ok(sheet.scale >= 2 && sheet.scale <= 5, `比例 ${sheet.scale} 应在合理范围`);
});

// 以下针对审查发现的问题：把程序故意改坏，验算必须报告不通过
const prog = (n, params = {}) => { const r = evaluate(params), m = makePrograms(r), p = m.programs.find(q => q.number === n); return { r, p, m, text: d => post(p, d, m.setup).text }; };
const bad = (p, text, r) => verify(p, text, r).some(q => !q.ok);

test('腹板：快移撞轮毂、撞杯壁都要报', () => {
  const { r, p, text } = prog(1003), t = text('fanuc');
  assert.ok(!bad(p, t, r));
  for (const x of ['X0.000', 'X12.500']) assert.ok(bad(p, t.replace(/(G43 H1 Z80\.000)/, `$1\r\nG0 ${x} Y0.000\r\nG0 Z-9.000\r\nG0 Z3.000`), r), x);
});
test('杯壁孔：Y 偏移、快移进孔壁、钻得过深都要报', () => {
  const { r, p, text } = prog(1004), t = text('fanuc');
  assert.ok(!bad(p, t, r));
  assert.ok(bad(p, t.replaceAll('Y0.000', 'Y2.000'), r));
  assert.ok(bad(p, t.replaceAll('Z14.500', 'Z10.000'), r));
  const low = Math.min(...[...t.matchAll(/G1 Z([\d.]+)/g)].map(q => +q[1])).toFixed(3);
  assert.ok(bad(p, t.replaceAll(`G1 Z${low}`, 'G1 Z2.000'), r));
});
test('车削：没切断、钻不通、快移撞毛坯、切进成品都要报', () => {
  const { r, p, text } = prog(1001), t = text('fanuc'), v = verify(p, t, r);
  assert.ok(v.every(q => q.ok));
  const last = t.lastIndexOf('T0707'), part = t.slice(last), xs = [...part.matchAll(/G1 X([\d.]+)/g)].map(q => q[0]);
  assert.ok(bad(p, t.slice(0, last) + part.replace(xs.at(-1), 'G1 X4.000'), r), '没切断');
  const drill = t.indexOf('T0303'), ream = t.indexOf('T0404'), deep = t.slice(drill, ream);
  assert.ok(bad(p, t.slice(0, drill) + deep.replace(/G1 Z-(\d+)/g, (m, z) => +z > 9 ? 'G1 Z-9' : m) + t.slice(ream).replace(/G1 Z-2\d\.\d+/, 'G1 Z-5.000'), r), '钻不通');
  assert.ok(bad(p, t.replace('T0303', 'T0303\r\nG0 X10.000 Z2.000\r\nG0 Z-6.000'), r), '撞毛坯');
  assert.ok(bad(p, t.replace(/G1 X34\.000/, 'G1 X33.000').replace(/G0 X34\.000/, 'G0 X33.000'), r), '外圆车小');
});
test('西门子先回安全高度，用公制进给；海德汉说明不设原点', () => {
  const { text } = prog(1004), s = text('siemens').split('\r\n'), i = s.indexOf('G54');
  assert.match(s[i + 1], /^G0 Z80/); assert.ok(s.some(q => q.includes('G710')));
  assert.match(text('heidenhain'), /ACTIVATE THE WORK PRESET/);
});
test('换刀位置不够远时自动加大并提示', () => {
  const m = makePrograms(evaluate({}), { stock: 80, safeX: 60 });
  assert.ok(m.setup.safeX >= 100); assert.ok(m.warnings.some(w => w.includes('换刀位置')));
});
test('多组尺寸的全部程序都通过验算', () => {
  for (const q of [{ webStyle: 'posts', webZ: 4, taper: 12, rRoot: 2.5, rBack: 3, D: 38, hubL: 16 }, { rRoot: 0, rBack: 0, rWeb: 0, rRim: 0, taper: 0 }, { taper: 20, webZ: -4, hubL: 18, shaftD: 2, W: 28 }]) {
    const r = evaluate(q), m = makePrograms(r);
    for (const p of m.programs) assert.ok(verify(p, post(p, 'fanuc', m.setup).text, r).every(v => v.ok), JSON.stringify(q) + p.number);
  }
});
test('图纸总宽是实际外形宽度', () => {
  const r = evaluate({ taper: 20 }), t = drawingSheet(r).items.filter(i => i.t === 'text').map(i => i.s);
  assert.ok(t.includes('21.74 ±0.05'), t.join('|'));
});
test('复查发现的漏报：缺外圆、缺铰孔、钻尖刚穿透、G00 写法、安全高度太低', () => {
  const a = prog(1001), t = a.text('fanuc'), od = t.indexOf('G0 X35.000'), end = t.indexOf('G0 X120.000', od);
  assert.ok(od > 0 && bad(a.p, t.slice(0, od) + t.slice(end), a.r), '缺外圆');
  const i = t.indexOf('T0404'), j = t.indexOf('T05 ', i);
  assert.ok(bad(a.p, t.slice(0, i) + t.slice(i, j).replace(/^G[01] .*\r\n/gm, '') + t.slice(j), a.r), '缺铰孔');
  const w = prog(1003), wt = w.text('fanuc');
  assert.ok(bad(w.p, wt.replace(/G1 Z-([\d.]+)/g, (m, z) => +z > 11.6 ? 'G1 Z-11.600' : m), w.r), '腹板钻尖');
  const b = prog(1004), bt = b.text('fanuc'), low = Math.min(...[...bt.matchAll(/G1 Z([\d.]+)/g)].map(q => +q[1])).toFixed(3);
  assert.ok(bad(b.p, bt.replaceAll(`G1 Z${low}`, 'G1 Z12.800'), b.r), '杯壁钻尖');
  assert.ok(bad(b.p, bt.replace('G0 Z14.500', 'G00 Z10.000\r\nG00 Z20.000\r\nG0 Z14.500'), b.r), 'G00');
  assert.ok(makePrograms(b.r, { safeZ: 15 }).setup.safeZ >= 28);
  assert.ok(bad(b.p, post(b.p, 'siemens', { ...b.m.setup, safeZ: 15 }).text, b.r), '低位定位');
});
