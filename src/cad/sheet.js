// A3 工程图。图元坐标为图纸毫米，原点在左下角，y 向上。可输出 SVG、DXF、PDF。
import { MATERIALS } from '../core/spool.js';
import { inHole } from '../fem/spool.js';
import { flangeEnds } from '../cam/paths.js';
import { sample } from '../core/contour.js';
import { windowContour } from '../core/web.js';

export const SHEET = { w: 420, h: 297 };
const LAYERS = { OUTLINE: 0.5, THIN: 0.18, HATCH: 0.13, CENTER: 0.18, DIM: 0.18, FRAME: 0.5, TEXT: 0.18 };
export const textWidth = (s, h) => [...s].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58), 0) * h;
const f2 = v => String(+v.toFixed(2));
/** H7 上偏差（mm），孔径 1 到 6 mm。 */
export const h7 = d => d <= 3 ? 0.010 : 0.012;

export function drawingSheet(r, info = {}) {
  const g = r.geom, p = r.params, u = r.used, items = [];
  const S = [5, 4, 3, 2.5, 2].find(s => p.D * s <= 140 && Math.max(p.W, p.hubL + 2 * Math.abs(p.webZ)) * s <= 118) || 2;
  const line = (x1, y1, x2, y2, layer = 'OUTLINE') => items.push({ t: 'line', x1, y1, x2, y2, layer });
  const arc = (x, y, R, a0, a1, layer = 'OUTLINE') => items.push({ t: 'arc', x, y, R, a0: Math.min(a0, a1), a1: Math.max(a0, a1), layer });
  const circle = (x, y, R, layer = 'OUTLINE') => items.push({ t: 'circle', x, y, R, layer });
  const text = (x, y, s, h = 3.5, align = 'left', rot = 0) => items.push({ t: 'text', x, y, s, h, align, rot, layer: 'TEXT' });
  const tri = (x, y, a) => { const c = Math.cos(a), s = Math.sin(a), L = 2.6, w = 0.45; items.push({ t: 'fill', pts: [[x, y], [x - L * c + w * s, y - L * s - w * c], [x - L * c - w * s, y - L * s + w * c]], layer: 'DIM' }); };

  // 图框和标题栏
  for (const [x, y, w, h] of [[10, 10, 400, 277], [230, 10, 180, 44]]) { line(x, y, x + w, y, 'FRAME'); line(x + w, y, x + w, y + h, 'FRAME'); line(x + w, y + h, x, y + h, 'FRAME'); line(x, y + h, x, y, 'FRAME'); }
  for (const y of [21, 32, 43]) line(230, y, 410, y, 'THIN');
  line(320, 10, 320, 54, 'THIN');
  const m = MATERIALS[p.material];
  [['名称', info.name || '水滴轮线杯'], ['图号', info.number || 'OS-001'], ['材料', m.name], ['重量（计算）', `${r.cup.mass.toFixed(2)} g`]].forEach(([a, b], i) => text(233, 46.5 - 11 * i, `${a}：${b}`, 4));
  [['比例', `${S}:1（A3）`], ['单位', 'mm'], ['日期', info.date || ''], ['状态', '草稿，未审核']].forEach(([a, b], i) => text(323, 46.5 - 11 * i, `${a}：${b}`, 4));

  // 主视图：全剖
  const cx = 104, cy = 172, X = z => cx + z * S, Y = q => cy + q * S;
  const [zA, zB] = flangeEnds(g); // 边缘有圆角和倾角，实际总宽略小于设计的理论尖角宽度
  const half = sgn => {
    for (const s of g.segments) {
      if (s.type === 'line') line(X(s.a[0]), Y(sgn * s.a[1]), X(s.b[0]), Y(sgn * s.b[1]));
      else arc(X(s.cz), Y(sgn * s.cr), s.R * S, sgn > 0 ? s.a0 : -s.a0, sgn > 0 ? s.a1 : -s.a1);
    }
    const phi = sgn > 0 ? 0 : Math.PI;
    if (g.holes.n) for (const row of g.holes.rows) if (inHole(g, row.z, (g.Ri + g.Rb) / 2, phi)) for (const k of [-1, 1]) line(X(row.z + k * g.holes.a), Y(sgn * g.Ri), X(row.z + k * g.holes.a), Y(sgn * g.Rb));
    const w = g.web;
    if (w.n && inHole(g, p.webZ, w.style === 'posts' ? (w.ra + w.rb) / 2 : w.r, phi)) for (const q of w.style === 'posts' ? [w.ra, w.rb] : [w.r - w.a, w.r + w.a]) line(X(g.w0), Y(sgn * q), X(g.w1), Y(sgn * q));
    // 剖面线：沿 45° 扫描，落在材料里才画
    const poly = sample(g.segments, 0.1).flat().map(q => q.p);
    const solid = (z, q) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [e, f] = poly[j]; if ((b > q) !== (f > q) && z < (e - a) * (q - b) / (f - b) + a) c = !c; }
      return c && !inHole(g, z, q, phi);
    };
    const zs = poly.map(q => q[0]), z0 = Math.min(...zs), z1 = Math.max(...zs), step = 2.2 / S * Math.SQRT2, d = 0.06;
    for (let c = Math.ceil((z0 - g.Rf) / step) * step; c < z1 + g.Rf; c += step) {
      let on = null;
      for (let z = z0; z <= z1 + d; z += d) {
        const q = sgn * (z - c), ins = q > g.Rs && q < g.Rf && solid(z, q);
        if (ins && on === null) on = z;
        if (!ins && on !== null) { if (z - on > 2 * d) line(X(on), Y(on - c), X(z - d), Y(z - d - c), 'HATCH'); on = null; }
      }
    }
  };
  half(1); half(-1);
  const zMin = Math.min(-p.W / 2, p.webZ - p.hubL / 2), zMax = Math.max(p.W / 2, p.webZ + p.hubL / 2);
  line(X(zMin) - 6, cy, X(zMax) + 6, cy, 'CENTER');
  for (const s of [1, -1]) line(X(-p.W / 2), Y(s * g.Rf - s * u.rRim), X(-p.W / 2), Y(s * g.Rf - s * u.rRim), 'THIN');

  // 尺寸标注
  const dimH = (z0, z1, from, y, label, zt = null) => { // 水平尺寸，自 from（图纸 y）引出
    const a = X(z0), b = X(z1), up = y > from ? 1 : -1, small = Math.abs(b - a) < textWidth(label, 3.2) + 6;
    for (const x of [a, b]) line(x, from + up, x, y + up * 1.5, 'DIM');
    if (small) { const at = Math.max(b + 6, zt === null ? 0 : X(zt) + 1.5); line(a - 5, y, at + textWidth(label, 3.2) + 1, y, 'DIM'); tri(a, y, 0); tri(b, y, Math.PI); text(at, y + 0.8, label, 3.2); }
    else { line(a, y, b, y, 'DIM'); tri(a, y, Math.PI); tri(b, y, 0); text(zt === null ? (a + b) / 2 : X(zt), y + 0.8, label, 3.2, 'center'); }
  };
  const dimV = (R, z, x, label, up = 3) => { // 直径尺寸
    const s = Math.sign(x - X(z));
    for (const k of [1, -1]) line(X(z) + s, Y(k * R), x + s * 1.5, Y(k * R), 'DIM');
    line(x, Y(-R), x, Y(R), 'DIM'); tri(x, Y(R), Math.PI / 2); tri(x, Y(-R), -Math.PI / 2);
    text(x - 0.8, cy + (R * S > 14 ? up : R * S + 3), label, 3.2, R * S > 14 ? 'center' : 'left', 90);
  };
  const L = X(zMin), T = Y(g.Rf), B = Y(-g.Rf);
  dimV(g.Rf, -p.W / 2, L - 26, `⌀${f2(p.D)} ±0.05`);
  dimV(g.Rb, -g.zIn, L - 18, `⌀${f2(p.d)} ±0.05`);
  dimV(g.Ri, g.zOut, X(zMax) + 12, `⌀${f2(2 * g.Ri)} ±0.03`, (p.hubD / 2 * S + g.Ri * S) / 2);
  dimV(p.hubD / 2, p.webZ + p.hubL / 2, X(zMax) + 20, `⌀${f2(p.hubD)}`);
  dimV(g.Rs, p.webZ + p.hubL / 2, X(zMax) + 28, `⌀${f2(p.shaftD)} H7(+${h7(p.shaftD).toFixed(3)}/0) A`);
  dimH(zA, zB, T, T + 24, `${f2(zB - zA)} ±0.05`);
  dimH(zA, zA + p.tFlange, T, T + 8, `侧边厚 ${f2(p.tFlange)}（两侧）`);
  const rows = g.holes.rows;
  if (rows.length) dimH(zA, rows[rows.length - 1].z, T, T + 16, `末排孔 ${f2(rows[rows.length - 1].z - zA)}`);
  dimH(g.w0, g.w1, B, B - 8, `腹板 ${f2(p.tWeb)}`, p.webZ + p.hubL / 2);
  dimH(zA, p.webZ, B, B - 16, `腹板中心 ${f2(p.webZ - zA)}`, Math.max(zA + 8 / S, (zA + p.webZ - p.hubL / 2) / 2));
  dimH(p.webZ - p.hubL / 2, p.webZ + p.hubL / 2, B, B - 24, `轮毂 ${f2(p.hubL)}`);

  // 右视图
  const ex = 286, E = (x, y) => [ex + x * S, cy + y * S];
  for (const R of [g.Rf, g.Ri, p.hubD / 2, g.Rs]) circle(ex, cy, R * S);
  line(ex - g.Rf * S - 5, cy, ex + g.Rf * S + 5, cy, 'CENTER'); line(ex, cy - g.Rf * S - 5, ex, cy + g.Rf * S + 5, 'CENTER');
  const w = g.web;
  if (w.style === 'posts' && w.n) for (let i = 0; i < w.n; i++) {
    const a = 2 * Math.PI * i / w.n, c = Math.cos(a), s = Math.sin(a), rot = q => E(q[0] * c - q[1] * s, q[0] * s + q[1] * c);
    for (const q of windowContour(w)) if (q.type === 'line') line(...rot(q.a), ...rot(q.b)); else arc(...rot([q.cz, q.cr]), q.R * S, q.a0 + a, q.a1 + a);
  } else if (w.n) { circle(ex, cy, w.r * S, 'CENTER'); for (let i = 0; i < w.n; i++) circle(...E(w.r * Math.cos(2 * Math.PI * i / w.n), w.r * Math.sin(2 * Math.PI * i / w.n)), w.a * S); }
  text(cx, T + 34, 'A—A 全剖', 4, 'center'); text(ex, T + 34, '右视图', 4, 'center');

  // 尺寸表和技术要求
  const at = rows.map(q => f2(q.z - zA)), rowText = [];
  for (let i = 0; i < at.length; i += 3) rowText.push([i ? '' : '孔排位置', at.slice(i, i + 3).join(' / ')]);
  const table = [
    ['槽底 R 角', `R${f2(u.rRoot)}`], ['背面 R 角', `R${f2(u.rBack)}`], ['腹板 R 角', `R${f2(u.rWeb)}`], ['边缘 R 角', `R${f2(u.rRim)}`],
    ['侧边倾角', `${f2(p.taper)}°`], ['杯壁厚', `${f2(p.tWall)} ±0.03`],
    ...g.holes.n ? [['杯壁孔', `${g.holes.n * rows.length}×⌀${f2(p.holeD)}，每圈 ${g.holes.n} 个`], ...rowText, ['相邻排错开', p.stagger ? `${f2(180 / g.holes.n)}°` : '不错开']] : [],
    ...!w.n ? [['腹板', '实心']] : w.style === 'posts' ? [['腹板柱子', `${w.n} 根，宽 ${f2(w.w)}`], ['窗口内外圆', `R${f2(w.ra)} / R${f2(w.rb)}`], ['窗口圆角', `R${f2(w.rc)}`]] : [['腹板孔', `${w.n}×⌀${f2(2 * w.a)} 均布`], ['孔中心圆', `⌀${f2(2 * w.r)}`]],
  ];
  const tx = 356;
  text(tx, 276, '尺寸表', 4);
  table.forEach(([a, b], i) => { if (a) text(tx, 269 - 5.4 * i, `${a}：`, 2.9); text(tx + 20, 269 - 5.4 * i, b, 2.9); });
  text(tx, 269 - 5.4 * table.length, '孔排位置从杯体最左端量起', 2.5);
  ['技术要求（建议值，投产前由工艺人员确认）',
    '1. 未注线性尺寸公差按 GB/T 1804-f，未注锐边去毛刺 0.1 至 0.2。',
    '2. 外圆、底径对轴孔 A 的径向圆跳动不大于 0.02。',
    '3. 线槽表面 Ra 0.8，其余 Ra 1.6，不得有划线的刀痕和毛刺。',
    '4. 杯壁孔口两面倒钝，不得割线。尺寸为表面处理前的尺寸。',
    '5. 精加工后做动平衡；表面处理按需要另定。',
    '6. 本图由 OpenSpool 按设计参数生成，未经实物校准，未经审核不得投产。'].forEach((s, i) => text(16, 52 - 6 * i, s, i ? 3.2 : 4));
  return { items, scale: S };
}

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n3 = v => +v.toFixed(3);

export function sheetToSVG({ items }) {
  const H = SHEET.h, out = [];
  for (const i of items) {
    const st = `stroke="#000" stroke-width="${LAYERS[i.layer]}" fill="none"${i.layer === 'CENTER' ? ' stroke-dasharray="6 1 1 1"' : ''}`;
    if (i.t === 'line') out.push(`<path d="M${n3(i.x1)} ${n3(H - i.y1)}L${n3(i.x2)} ${n3(H - i.y2)}" ${st}/>`);
    else if (i.t === 'circle') out.push(`<circle cx="${n3(i.x)}" cy="${n3(H - i.y)}" r="${n3(i.R)}" ${st}/>`);
    else if (i.t === 'arc') { const q = a => `${n3(i.x + i.R * Math.cos(a))} ${n3(H - i.y - i.R * Math.sin(a))}`; out.push(`<path d="M${q(i.a0)}A${n3(i.R)} ${n3(i.R)} 0 ${i.a1 - i.a0 > Math.PI ? 1 : 0} 0 ${q(i.a1)}" ${st}/>`); }
    else if (i.t === 'fill') out.push(`<path d="M${i.pts.map(q => `${n3(q[0])} ${n3(H - q[1])}`).join('L')}Z" fill="#000"/>`);
    else out.push(`<text x="${n3(i.x)}" y="${n3(H - i.y)}" font-size="${i.h}" text-anchor="${i.align === 'center' ? 'middle' : 'start'}"${i.rot ? ` transform="rotate(${-i.rot} ${n3(i.x)} ${n3(H - i.y)})"` : ''} fill="#000">${esc(i.s)}</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${H}" width="${SHEET.w}mm" height="${H}mm" font-family="'PingFang SC','Microsoft YaHei','Noto Sans SC',sans-serif"><rect width="100%" height="100%" fill="#fff"/>${out.join('')}</svg>`;
}

/** DXF R12，按 1:1 输出（图纸坐标除以比例），可以直接量取和用于编程。 */
export function sheetToDXF({ items, scale }) {
  const o = [], put = (...a) => { for (let i = 0; i < a.length; i += 2) o.push(a[i], typeof a[i + 1] === 'number' ? (Number.isInteger(a[i + 1]) && a[i] >= 60 && a[i] < 80 ? a[i + 1] : a[i + 1].toFixed(5)) : a[i + 1]); };
  const uni = s => [...s].map(c => c.charCodeAt(0) > 126 ? `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}` : c).join('');
  const k = 1 / scale, deg = a => ((a * 180 / Math.PI) % 360 + 360) % 360;
  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4, 9, '$EXTMIN', 10, 0, 20, 0, 9, '$EXTMAX', 10, SHEET.w * k, 20, SHEET.h * k, 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 2, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid', 72, 65, 73, 0, 40, 0,
    0, 'LTYPE', 2, 'CENTER', 70, 0, 3, 'Center', 72, 65, 73, 4, 40, 9 * k, 49, 6 * k, 49, -k, 49, k, 49, -k, 0, 'ENDTAB');
  put(0, 'TABLE', 2, 'LAYER', 70, Object.keys(LAYERS).length);
  Object.keys(LAYERS).forEach((n, i) => put(0, 'LAYER', 2, n, 70, 0, 62, [7, 8, 8, 1, 3, 7, 3][i], 6, n === 'CENTER' ? 'CENTER' : 'CONTINUOUS'));
  put(0, 'ENDTAB', 0, 'TABLE', 2, 'STYLE', 70, 1, 0, 'STYLE', 2, 'CN', 70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'simhei.ttf', 4, '', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const i of items) {
    if (i.t === 'line') { if (i.x1 !== i.x2 || i.y1 !== i.y2) put(0, 'LINE', 8, i.layer, 10, i.x1 * k, 20, i.y1 * k, 11, i.x2 * k, 21, i.y2 * k); }
    else if (i.t === 'circle') put(0, 'CIRCLE', 8, i.layer, 10, i.x * k, 20, i.y * k, 40, i.R * k);
    else if (i.t === 'arc') put(0, 'ARC', 8, i.layer, 10, i.x * k, 20, i.y * k, 40, i.R * k, 50, deg(i.a0), 51, deg(i.a1));
    else if (i.t === 'fill') { const [a, b, c] = i.pts; put(0, 'SOLID', 8, i.layer, 10, a[0] * k, 20, a[1] * k, 11, b[0] * k, 21, b[1] * k, 12, c[0] * k, 22, c[1] * k, 13, c[0] * k, 23, c[1] * k); }
    else { put(0, 'TEXT', 8, i.layer, 10, i.x * k, 20, i.y * k, 40, i.h * k, 1, uni(i.s), 50, i.rot, 7, 'CN'); if (i.align === 'center') put(72, 1, 11, i.x * k, 21, i.y * k); }
  }
  put(0, 'ENDSEC', 0, 'EOF');
  return o.join('\r\n') + '\r\n';
}

/** PDF：几何为矢量；文字由浏览器字体栅格化成高分辨率透明图，任何阅读器都能正常显示中文。 */
export async function sheetToPDF({ items }) {
  const enc = new TextEncoder(), k = 72 / 25.4, objects = [], n = v => (v * k).toFixed(3);
  const deflate = async d => new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const add = (dict, data) => { objects.push({ dict, data }); return objects.length; };
  add('<</Type/Catalog/Pages 2 0 R>>'); add(''); add('');
  const c = ['0 G 0 g 1 J 1 j'], images = [], cache = new Map(), DPM = 24;
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  for (const i of items) {
    if (i.t !== 'text' && i.t !== 'fill') c.push(`${n(LAYERS[i.layer])} w ${i.layer === 'CENTER' ? `[${n(6)} ${n(1)} ${n(1)} ${n(1)}] 0 d` : '[] 0 d'}`);
    if (i.t === 'line') c.push(`${n(i.x1)} ${n(i.y1)} m ${n(i.x2)} ${n(i.y2)} l S`);
    else if (i.t === 'arc' || i.t === 'circle') {
      const a0 = i.a0 ?? 0, a1 = i.a1 ?? 2 * Math.PI, m = Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 4))), d = (a1 - a0) / m, h = 4 / 3 * Math.tan(d / 4) * i.R;
      const q = a => [i.x + i.R * Math.cos(a), i.y + i.R * Math.sin(a)];
      c.push(`${q(a0).map(n).join(' ')} m`);
      for (let j = 0; j < m; j++) { const a = a0 + d * j, b = a + d, [x0, y0] = q(a), [x1, y1] = q(b); c.push([x0 - h * Math.sin(a), y0 + h * Math.cos(a), x1 + h * Math.sin(b), y1 - h * Math.cos(b), x1, y1].map(n).join(' ') + ' c'); }
      c.push('S');
    } else if (i.t === 'fill') c.push(i.pts.map((q, j) => `${n(q[0])} ${n(q[1])} ${j ? 'l' : 'm'}`).join(' ') + ' f');
    else {
      const key = `${i.h}|${i.s}`;
      if (!cache.has(key)) {
        const font = `${i.h * DPM}px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif`;
        cx.font = font; const w = Math.ceil(cx.measureText(i.s).width) + 4, h = Math.ceil(i.h * DPM * 1.5);
        cv.width = w; cv.height = h; cx.font = font; cx.fillText(i.s, 2, i.h * DPM * 1.1);
        const px = cx.getImageData(0, 0, w, h).data, al = new Uint8Array(w * h);
        for (let j = 0; j < al.length; j++) al[j] = px[4 * j + 3];
        const data = await deflate(al);
        const mask = add(`<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode/Length ${data.length}>>`, data);
        const black = await deflate(new Uint8Array(1));
        // 1×1 的黑色图配透明蒙版
        const id = add(`<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/SMask ${mask} 0 R/Filter/FlateDecode/Length ${black.length}>>`, black);
        images.push(id); cache.set(key, { id, w: w / DPM, h: h / DPM });
      }
      const q = cache.get(key), a = i.rot * Math.PI / 180, C = Math.cos(a), s = Math.sin(a), ox = (i.align === 'center' ? -q.w / 2 : 0), oy = -i.h * 0.4;
      c.push(`q ${n(q.w * C)} ${n(q.w * s)} ${n(-q.h * s)} ${n(q.h * C)} ${n(i.x + ox * C - oy * s)} ${n(i.y + ox * s + oy * C)} cm /T${q.id} Do Q`);
    }
  }
  const body = await deflate(enc.encode(c.join('\n'))), content = add(`<</Filter/FlateDecode/Length ${body.length}>>`, body);
  objects[1].dict = '<</Type/Pages/Kids[3 0 R]/Count 1>>';
  objects[2].dict = `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(SHEET.w)} ${n(SHEET.h)}]/Contents ${content} 0 R/Resources<</XObject<<${images.map(i => `/T${i} ${i} 0 R`).join('')}>>>>>>`;
  const parts = [], offs = []; let at = 0;
  const push = d => { const b = typeof d === 'string' ? enc.encode(d) : d; parts.push(b); at += b.length; };
  push('%PDF-1.5\n%\u00e2\u00e3\n');
  objects.forEach((o, i) => { offs.push(at); push(`${i + 1} 0 obj\n${o.dict}\n`); if (o.data) { push('stream\n'); push(o.data); push('\nendstream\n'); } push('endobj\n'); });
  const xref = at;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offs.map(v => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
