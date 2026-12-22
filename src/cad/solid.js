// 用 OpenCascade（replicad）建立精确实体，导出 STEP。轴线为 Z。
import { draw, makeCompound, makeCylinder, measureVolume, setOC } from 'replicad';
import { windowContour } from '../core/web.js';

const mid = s => { const t = (s.a0 + s.a1) / 2; return [s.cz + s.R * Math.cos(t), s.cr + s.R * Math.sin(t)]; };
/** 轮廓 → replicad 图形；map 把轮廓坐标换成草图坐标。 */
function outline(segments, map) {
  let pen = draw(map(segments[0].a));
  segments.forEach((s, i) => {
    const last = i === segments.length - 1;
    if (Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) < 1e-6) return;
    if (s.type === 'line') { if (!last) pen = pen.lineTo(map(s.b)); }
    else pen = pen.threePointsArcTo(map(last ? segments[0].a : s.b), map(mid(s)));
  });
  return pen.close();
}

export function buildSolid(r) {
  const g = r.geom;
  let solid = outline(g.segments, ([z, q]) => [q, z]).sketchOnPlane('XZ').revolve();
  const tools = [];
  for (const row of g.holes.rows) for (let i = 0; i < g.holes.n; i++) {
    const f = 2 * Math.PI * i / g.holes.n + row.phase, d = [Math.cos(f), Math.sin(f), 0];
    const lo = Math.sqrt(g.Ri ** 2 - g.holes.a ** 2) - 0.2;
    tools.push(makeCylinder(g.holes.a, g.Rb + 0.2 - lo, [d[0] * lo, d[1] * lo, row.z], d));
  }
  const w = g.web, h = g.w1 - g.w0 + 0.02;
  if (w.n && w.style === 'posts') {
    const one = outline(windowContour(w), p => p).sketchOnPlane('XY', g.w0 - 0.01).extrude(h);
    for (let i = 0; i < w.n; i++) tools.push(one.clone().rotate(360 * i / w.n, [0, 0, 0], [0, 0, 1]));
  } else for (let i = 0; i < w.n; i++) {
    const f = 2 * Math.PI * i / w.n;
    tools.push(makeCylinder(w.a, h, [w.r * Math.cos(f), w.r * Math.sin(f), g.w0 - 0.01], [0, 0, 1]));
  }
  if (tools.length) solid = solid.cut(makeCompound(tools));
  return solid;
}

export async function stepFile(r) {
  const solid = buildSolid(r), volume = measureVolume(solid);
  return { text: await solid.blobSTEP().text(), volume };
}
export { setOC };
