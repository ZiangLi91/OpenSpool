// 剖面图（上半部分），带主要尺寸。
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs, text) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text) e.textContent = text;
  return e;
};

export function drawSection(svg, r, full) {
  const g = r.geom, p = r.params, L = Math.max(p.W, p.hubL + 2 * Math.abs(p.webZ), 20);
  const w = 400, k = 250 / Math.max(L, g.Rf * 1.35), ox = 158, top = 40, oy = top + g.Rf * k, h = oy + 26;
  const X = z => ox + z * k, Y = q => oy - q * k, at = q => `${X(q[0]).toFixed(2)} ${Y(q[1]).toFixed(2)}`;
  const path = segs => `M${at(segs[0].a)}` + segs.map(s => s.type === 'line' ? `L${at(s.b)}`
    : `A${(s.R * k).toFixed(3)} ${(s.R * k).toFixed(3)} 0 0 ${s.a1 > s.a0 ? 0 : 1} ${at(s.b)}`).join('') + 'Z';
  const out = [];
  if (full) out.push(el('path', { d: path(g.region), fill: 'var(--line)' }));
  out.push(el('path', { d: path(g.segments), fill: 'var(--metal)', stroke: 'var(--ink)', 'stroke-width': 1.2 }));
  const hole = (x, y, hw, hh) => out.push(el('rect', { x: x - hw, y: y - hh, width: 2 * hw, height: 2 * hh, fill: 'var(--bg)', stroke: 'var(--ink)', 'stroke-width': 0.8, 'stroke-dasharray': '3 2' }));
  if (g.holes.n) for (const q of g.holes.rows) hole(X(q.z), Y((g.Ri + g.Rb) / 2), g.holes.a * k, p.tWall * k / 2);
  if (g.web.n) { const w = g.web, [a, b] = w.style === 'posts' ? [w.ra, w.rb] : [w.r - w.a, w.r + w.a]; hole(X(p.webZ), Y((a + b) / 2), p.tWeb * k / 2, (b - a) * k / 2); }
  const dim = { stroke: 'var(--soft)', 'stroke-width': 1 };
  out.push(el('line', { x1: 8, x2: 306, y1: oy, y2: oy, ...dim, 'stroke-dasharray': '12 3 2 3' }));
  // 总宽
  const x0 = X(-p.W / 2), x1 = X(p.W / 2);
  for (const x of [x0, x1]) out.push(el('line', { x1: x, x2: x, y1: top - 4, y2: 16, ...dim }));
  out.push(el('line', { x1: x0, x2: x1, y1: 22, y2: 22, ...dim }), el('text', { x: ox, y: 15, 'text-anchor': 'middle' }, `总宽 ${p.W.toFixed(1)}`));
  // 直径引线，避免文字重叠
  let last = -99;
  for (const [name, d, z] of [['外径', p.D, p.W / 2 - p.tFlange / 2], ['底径', p.d, 0], ['轮毂', p.hubD, p.webZ + p.hubL / 2], ['轴', p.shaftD, p.webZ + p.hubL / 2]]) {
    const y = Y(d / 2), ty = Math.max(y, last + 16); last = ty;
    out.push(el('path', { d: `M${X(z)} ${y}H308L318 ${ty}`, fill: 'none', ...dim, 'stroke-opacity': 0.7 }),
      el('text', { x: 322, y: ty + 4 }, `${name} ⌀${d.toFixed(d % 1 ? 2 : 1)}`));
  }
  const c = g.corners.rootL.arc;
  if (c) {
    const m = (c.a0 + c.a1) / 2, px = X(c.cz + c.R * Math.cos(m)), py = Y(c.cr + c.R * Math.sin(m));
    out.push(el('path', { d: `M${px} ${py}L${px + 26} ${top + 4}`, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.2 }),
      el('text', { x: px + 28, y: top + 6, style: 'fill:var(--accent);paint-order:stroke;stroke:var(--bg);stroke-width:3px' }, `R${r.used.rRoot.toFixed(1)}`));
  }
  svg.setAttribute('viewBox', `0 0 ${w} ${h.toFixed(0)}`);
  svg.replaceChildren(...out);
}
