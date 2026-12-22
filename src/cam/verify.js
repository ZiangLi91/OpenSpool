// 刀路验算：重新解析写出的程序文本，用同样大小的刀具在软件里切一遍，
// 检查过切、残留、切断和快速移动碰撞。这不能代替机床仿真：不检查刀柄、卡盘和机床行程。
import { sample } from '../core/contour.js';
import { inHole } from '../fem/spool.js';
import { STEP, insertProfile } from './paths.js';

/** 解析程序：返回每个工步的移动 [{g, x, y, z, a, i, j}]，车床 X 已换成半径。 */
export function parse(text, lathe) {
  const ops = []; let cur = null, pos = {}, g = 0, cc = null;
  for (const raw of text.split(/\r?\n/)) {
    const klar = /^\d+ /.test(raw), s = raw.replace(/^\d+ /, '').replace(/\(.*?\)/g, '').replace(/;.*/, '').trim();
    if (!s) continue;
    if (/^T\d+/.test(s) || /^TOOL CALL/.test(s)) { cur = []; ops.push(cur); pos = {}; continue; }
    if (/ T\d+ M6|^G91/.test(s)) continue;
    const w = {}; for (const m of s.matchAll(/([XYZAIJ])([+-]?\d+\.?\d*)/g)) w[m[1].toLowerCase()] = +m[2];
    if (klar) {
      if (/^CC/.test(s)) { cc = [w.x, w.y]; continue; }
      if (/^C /.test(s)) { cur.push(pos = { ...pos, ...w, g: /DR\+/.test(s) ? 3 : 2, cx: cc[0], cy: cc[1] }); continue; }
      if (/^L /.test(s) && cur && Object.keys(w).length) cur.push(pos = { ...pos, ...w, g: /FMAX/.test(s) ? 0 : 1 });
      continue;
    }
    const m = s.match(/^G0?([0123])\b/); if (m) g = +m[1];
    if (!cur || !m && !/^G43/.test(s) || !Object.keys(w).length) continue;
    if (lathe && w.x !== undefined) w.x /= 2;
    const n = { ...pos, ...w, g }; if (g > 1) { n.cx = pos.x + w.i; n.cy = pos.y + w.j; } delete n.i; delete n.j;
    cur.push(pos = n);
  }
  return ops;
}

const alongArc = (p, q, fn) => { // 沿直线或圆弧取点
  if (q.g < 2) { const L = Math.hypot(q.x - p.x, q.y - p.y, (q.z - p.z)), n = Math.max(1, Math.ceil(L / 0.05)); for (let i = 1; i <= n; i++) fn(p.x + (q.x - p.x) * i / n, p.y + (q.y - p.y) * i / n, p.z + (q.z - p.z) * i / n); return; }
  const R = Math.hypot(p.x - q.cx, p.y - q.cy), a = Math.atan2(p.y - q.cy, p.x - q.cx); let d = Math.atan2(q.y - q.cy, q.x - q.cx) - a;
  if (q.g === 3) while (d <= 1e-6) d += 2 * Math.PI; else while (d >= -1e-6) d -= 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(d) * R / 0.05)); for (let i = 1; i <= n; i++) fn(q.cx + R * Math.cos(a + d * i / n), q.cy + R * Math.sin(a + d * i / n), p.z + (q.z - p.z) * i / n);
};

function checkField(moves, c) { // 高度场切除
  const { field: { u0, H }, w, rc, top, shift, lo, hi, type } = c, g = insertProfile(w, rc), M = new Float64Array(H.length).fill(top);
  let crash = 0, prev = null;
  for (const m of moves) {
    const q = type === 'groove' ? { u: m.z + shift, y: m.x } : { u: m.x - w, y: m.z + shift };
    if (!prev || Number.isNaN(q.u) || Number.isNaN(q.y)) { prev = q; continue; }
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(q.u - prev.u), Math.abs(q.y - prev.y)) / STEP));
    if (Math.min(q.y, prev.y) < top + 0.5) for (let i = 0; i <= n; i++) {
      const u = prev.u + (q.u - prev.u) * i / n, y = prev.y + (q.y - prev.y) * i / n, k = Math.round((u - u0) / STEP);
      for (let j = 0; j < g.length; j++) {
        const h = y + g[j], at = k + j; if (at < 0 || at >= H.length) continue;
        if (h < M[at] - 1e-9) { if (m.g === 0) crash = Math.max(crash, M[at] - h); M[at] = h; }
      }
    }
    prev = q;
  }
  // 过切：切到的点离目标轮廓的最近距离（在材料内部）
  let gouge = 0;
  for (let i = 0; i < M.length; i++) if (H[i] > -100 && M[i] < H[i] - 1e-9) {
    let d = H[i] - M[i];
    for (let k = 1; k * STEP < d; k++) if ((H[i - k] ?? Infinity) <= M[i] || (H[i + k] ?? Infinity) <= M[i]) d = k * STEP;
    gouge = Math.max(gouge, d);
  }
  let left = 0;
  const a = Math.ceil((lo - u0) / STEP), b = Math.floor((hi - u0) / STEP);
  // 残留按到目标轮廓的最近距离算，陡壁旁的竖向差不算残留
  for (let i = a; i <= b; i++) if (M[i] - H[i] > 0.01) {
    let d = M[i] - H[i];
    for (let j = Math.max(0, i - 60); j <= Math.min(H.length - 1, i + 60); j++) { const dv = H[j] >= M[i] ? 0 : M[i] - H[j]; d = Math.min(d, Math.hypot((j - i) * STEP, dv)); }
    left = Math.max(left, d);
  }
  return { gouge, left, crash };
}

/** 截面是否为实体（不含孔）。 */
function sectionTest(r) {
  const poly = sample(r.geom.segments, 0.05).flat().map(q => q.p);
  return (z, q) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [e, f] = poly[j]; if ((b > q) !== (f > q) && z < (e - a) * (q - b) / (f - b) + a) c = !c; } return c; };
}

const LH = 0.1, SKIN = 0.1; // 车削整体模拟的格子大小和允差
/** 整道车削工序：从毛坯开始逐把刀切除，检查每个工步的撞料和切进成品，并确认轴孔贯通、工件切断。 */
function checkLathe(ops, program, r) {
  const { side, face, Rst, total, partW, hubTop } = program.lathe, g = r.geom, solid = sectionTest(r);
  const z0 = -(total + partW + 6), nz = Math.ceil((2 - z0) / LH), nr = Math.ceil((Rst + 1) / LH), part = new Uint8Array(nz * nr), stock = new Uint8Array(nz * nr);
  for (let i = 0; i < nz; i++) for (let j = 0; j < nr; j++) if ((j + 0.5) * LH < g.Rf + 0.1) part[i * nr + j] = solid(side * (z0 + (i + 0.5) * LH + face), (j + 0.5) * LH);
  for (let j = 0; j < nr; j++) { // 调头后：背面已加工好，朝外一侧还是满料，端面留 0.3
    const q = (j + 0.5) * LH; let open = true;
    for (let i = nz - 1; i >= 0; i--) { const z = z0 + (i + 0.5) * LH, k = i * nr + j; if (part[k]) open = false; stock[k] = side > 0 ? q < Rst && z < 1 : part[k] || open && z < 0.3 && z > -total && q > g.Rs && q < g.Rf; }
  }
  const mandrel = side < 0 ? hubTop - face - 0.5 : -Infinity, problems = [];
  let gouge = 0, crash = 0;
  ops.forEach((moves, n) => {
    const { t, w, d } = program.ops[n].shape; let prev = null, hit = 0, bad = 0;
    for (const m of moves) {
      if (m.x === undefined || m.z === undefined) { prev = null; continue; }
      const p = prev || m, L = Math.max(1, Math.ceil(Math.max(Math.abs(m.x - p.x), Math.abs(m.z - p.z)) / LH));
      for (let s = 0; s <= L; s++) {
        const x = p.x + (m.x - p.x) * s / L, z = p.z + (m.z - p.z) * s / L;
        const [a, b, c, e] = t === 'od' ? [x, x + 5, z, z + 5] : t === 'drill' ? [-1, x + d / 2, z, z + 60] : t === 'face' ? [x - w, x, z, z + 40] : [x, x + 20, z, z + w];
        const i0 = Math.max(0, Math.ceil((c + SKIN - z0) / LH - 0.5)), i1 = Math.min(nz - 1, Math.floor((e - SKIN - z0) / LH - 0.5)), j0 = Math.max(0, Math.ceil((a + SKIN) / LH - 0.5)), j1 = Math.min(nr - 1, Math.floor((b - SKIN) / LH - 0.5));
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
          const k = i * nr + j;
          if (part[k] || (j + 0.5) * LH < g.Rs && z0 + (i + 0.5) * LH < mandrel) bad++;
          if (stock[k]) { if (m.g === 0) hit++; stock[k] = 0; }
        }
      }
      prev = m;
    }
    if (hit) problems.push(`${program.ops[n].name}：快速移动碰到材料`); if (bad) problems.push(`${program.ops[n].name}：切进成品或芯轴`);
    crash += hit; gouge += bad;
  });
  if (side > 0) { // 切断槽里不能再有材料；轴孔必须贯通
    const slot = Math.floor((-(total + 0.3 + partW / 2) - z0) / LH); let joined = false, blocked = false;
    for (let j = 0; j < nr; j++) if (stock[slot * nr + j]) joined = true;
    for (let i = 0; i < nz; i++) { const z = z0 + (i + 0.5) * LH; if (z < -0.2 && z > -total) for (let j = 0; (j + 0.5) * LH < g.Rs - 0.2; j++) if (stock[i * nr + j]) blocked = true; }
    if (joined) problems.push('PART OFF：没有切断'); if (blocked) problems.push('BORE：轴孔没有贯通');
  }
  let left = 0; // 外圆和端面不能留料
  for (let i = 0; i < nz; i++) for (let j = 0; j < nr; j++) if (stock[i * nr + j]) { const z = z0 + (i + 0.5) * LH; if (z > 0.15 || z > -total && (j + 0.5) * LH > g.Rf + 0.15) left++; }
  if (left) problems.push('外圆或端面还有余料');
  if (side > 0 && !ops.some((moves, n) => { const q = program.ops[n].shape; return q.t === 'drill' && Math.abs(q.d - 2 * g.Rs) < 1e-6 && moves.some(m => m.g === 1 && Math.abs(m.x) < 1e-6 && m.z <= -total); })) problems.push('BORE：轴孔没有铰到尺寸');
  return { gouge, crash, left, problems, ok: !problems.length };
}

function checkWeb(moves, c, r) { // 腹板俯视栅格：刀具到过且切穿的地方应当正好是孔或窗口
  const g = r.geom, N = 500, R = g.Ri, h = 2 * R / N, cutZ = new Float32Array(N * N).fill(99), rt = c.d / 2;
  let prev = null, crash = 0, wall = 0; const seen = new Set();
  const solid = sectionTest(r), e = g.web, wa = e.style === 'posts' ? e.ra : e.r - e.a, wb = e.style === 'posts' ? e.rb : e.r + e.a, DR = 0.05;
  const top = Array.from({ length: Math.ceil(g.Rf / DR) }, (_, i) => { const q = (i + 0.5) * DR; if (q > wa - 0.05 && q < wb + 0.05) return -Infinity; for (let z = c.z0 + 0.01; z > g.w0; z -= 0.02) if (solid(z, q)) return z - c.z0; return -Infinity; });
  for (const m of moves) {
    if (prev && m.x !== undefined && m.z !== undefined && prev.x !== undefined && prev.z !== undefined) alongArc(prev, m, (x, y, z) => {
      if (z < 0.1) { const q = Math.hypot(x, y); for (let i = Math.max(0, Math.ceil((q - rt + 0.06) / DR)); i < top.length && (i + 1) * DR < q + rt - 0.06; i++) if (top[i] > z + 0.03) wall = Math.max(wall, top[i] - z); } // 碰到轮毂、杯壁或侧边
      if (z > c.webTop + 1e-6) return;
      const key = `${Math.round(x * 50)},${Math.round(y * 50)},${Math.round(z * 50)}`; if (seen.has(key)) return; seen.add(key);
      for (let i = Math.floor((x - rt + R) / h); i <= (x + rt + R) / h; i++) for (let j = Math.floor((y - rt + R) / h); j <= (y + rt + R) / h; j++) {
        if (i < 0 || j < 0 || i >= N || j >= N || Math.hypot((i + 0.5) * h - R - x, (j + 0.5) * h - R - y) > rt) continue;
        const k = i * N + j, e = z + (c.tip || 0) * Math.hypot((i + 0.5) * h - R - x, (j + 0.5) * h - R - y) / rt; // 钻尖是锥形，边缘比中心浅
        if (m.g === 0 && e < Math.min(cutZ[k], c.webTop) - 1e-3) crash = Math.max(crash, Math.min(cutZ[k], c.webTop) - e); cutZ[k] = Math.min(cutZ[k], e);
      }
    });
    prev = m;
  }
  let over = 0, left = 0, want = 0; const mid = (g.w0 + g.w1) / 2, near = (x, y, state) => { for (let a = 0; a < 8; a++) for (const d of [h * 1.5]) if (inHole(g, mid, Math.hypot(x + d * Math.cos(a * Math.PI / 4), y + d * Math.sin(a * Math.PI / 4)), Math.atan2(y + d * Math.sin(a * Math.PI / 4), x + d * Math.cos(a * Math.PI / 4))) !== state) return true; return false; };
  const depth = c.webBottom + 0.29;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = (i + 0.5) * h - R, y = (j + 0.5) * h - R, q = Math.hypot(x, y); if (q > R - 0.05) continue;
    const hole = inHole(g, mid, q, Math.atan2(y, x)), z = cutZ[i * N + j]; want += hole;
    if (near(x, y, hole)) continue; // 边界上的格子不判
    if (!hole && z < c.webTop - 1e-3) over++; if (hole && z > depth) left++;
  }
  return { gouge: over * h * h, left: left * h * h, crash: Math.max(crash, wall), area: true, want: want * h * h };
}

function checkBarrel(moves, c, r) { // 按刀具实际位置检查：孔位、Y 偏移、深度、快移碰料
  const g = r.geom, rt = c.d / 2, solid = sectionTest(r), DZ = 0.05, zs = c.x0 - r.params.W - 2, N = Math.ceil((r.params.W + 6) / DZ);
  const outer = new Float64Array(N), inner = new Float64Array(N);
  for (let i = 0; i < N; i++) { const z = zs + (i + 0.5) * DZ; for (let q = g.Rf; q > g.Rs; q -= 0.05) if (solid(z, q)) { outer[i] ||= q; if (q < g.Ri - 0.3) { inner[i] = q; break; } } }
  const high = (arr, x) => { let m = 0; for (let i = Math.max(0, Math.ceil((x + c.x0 - rt + 0.05 - zs) / DZ - 0.5)); i < N && zs + (i + 0.5) * DZ < x + c.x0 + rt - 0.05; i++) m = Math.max(m, arr[i]); return m; };
  const holes = g.holes.rows.flatMap(row => Array.from({ length: g.holes.n }, (_, i) => ({ x: row.z - c.x0, a: 360 * i / g.holes.n + row.phase * 180 / Math.PI, z: g.Rb })));
  const find = (x, a) => holes.find(h => Math.abs(h.x - x) < 2e-3 && Math.abs(((a - h.a) % 360 + 540) % 360 - 180) < 2e-3);
  let gouge = 0, crash = 0, prev = null;
  for (const m of moves) {
    if ([m.x, m.y, m.z, m.a].some(v => v === undefined)) { prev = null; continue; }
    if (!prev && m.z < g.Rf + 0.2) crash = Math.max(crash, g.Rf + 0.2 - m.z); // 第一次定位必须在侧边以上
    const p = prev || m, L = Math.max(1, Math.ceil(Math.max(Math.abs(m.x - p.x), Math.abs(m.y - p.y), Math.abs(m.z - p.z)) / 0.1)), turn = m.a !== p.a;
    for (let i = 0; i <= L; i++) {
      const at = k => p[k] + (m[k] - p[k]) * i / L, x = at('x'), y = at('y'), z = at('z'), t = turn ? g.Rf : high(outer, x);
      if (z >= t - 0.01) continue;
      const h = !turn && Math.abs(y) < 2e-3 && find(x, m.a);
      if (!h) { if (m.g === 0) crash = Math.max(crash, t - z); else gouge = Math.max(gouge, t - z); continue; }
      if (m.g === 0 && z < h.z - 2e-3) crash = Math.max(crash, h.z - z);
      const low = high(inner, x); if (z < low + 0.1) gouge = Math.max(gouge, low + 0.1 - z);
      if (m.g === 1) h.z = Math.min(h.z, z);
    }
    prev = m;
  }
  const need = Math.sqrt(g.Ri ** 2 - g.holes.a ** 2);
  return { gouge, crash, left: holes.filter(h => h.z + (c.tip || 0) > need).length, count: true };
}

/**
 * 返回这道工序的验算结果。ok 的标准：过切 ≤0.01 mm，残留不超过刀尖圆角造成的量，快移不碰料；
 * 车削另外从毛坯开始模拟全部工步（格子 0.1 mm）。
 */
export function verify(program, text, r) {
  const ops = parse(text, program.kind === 'lathe'), out = [];
  if (ops.length !== program.ops.length) return [{ op: program.title, type: 'read', ok: false, gouge: 0, left: 0, crash: 0, problems: ['程序里的刀具数量不对'] }];
  if (program.kind === 'lathe') out.push({ op: program.title, type: 'lathe', ...checkLathe(ops, program, r) });
  program.ops.forEach((op, i) => {
    const c = op.check; if (!c) return;
    const q = c.type === 'web' ? checkWeb(ops[i], c, r) : c.type === 'barrel' ? checkBarrel(ops[i], c, r) : checkField(ops[i], c);
    const ok = q.area ? q.gouge < 0.01 && q.left < 0.02 * q.want && q.crash < 0.01 : q.count ? !q.left && q.gouge < 0.01 && q.crash < 0.01 : q.gouge < 0.011 && q.left < 0.02 + 0.42 * c.rc && q.crash < 0.011;
    out.push({ op: op.name, type: c.type, ...q, ok });
  });
  return out;
}
