// 后台线程：应力求解和 STEP 导出。
import { evaluate } from '../core/spool.js';
import { inHole, simulate, stressField } from '../fem/spool.js';
import { setOC, stepFile } from '../cad/solid.js';
import initOC from 'replicad-opencascadejs';

let spool, sim, oc;
const jobs = {
  stress({ params, loads, quality }) {
    spool = evaluate(params);
    let last = 0;
    sim = simulate(spool, loads, { quality, progress: (v, text) => { if (performance.now() - last > 80) { last = performance.now(); postMessage({ type: 'progress', v, text }); } } });
    postMessage({ type: 'solved', P: sim.P, tris: sim.tris, uMax: sim.uMax, pressure: sim.pressure, yield: sim.yield, info: sim.info });
  },
  sample({ points }) {
    const field = stressField(sim), g = spool.geom, seen = new Map(), values = {}, buffers = [];
    let peak = { v: -1 };
    for (const part in points) {
      const p = points[part], out = values[part] = new Float32Array(p.length / 3);
      buffers.push(out.buffer);
      for (let i = 0; i < out.length; i++) {
        const z = p[3 * i], r = Math.hypot(p[3 * i + 1], p[3 * i + 2]), phi = Math.atan2(p[3 * i + 2], p[3 * i + 1]), key = `${z.toFixed(3)},${r.toFixed(3)}`;
        let at = seen.get(key); if (!at) seen.set(key, at = field.locate(z, r));
        const v = out[i] = field.at(at, phi);
        // 轴孔处是固定约束，约束边上的应力没有意义，不计入最大值
        if (v <= peak.v || r < g.Rs + 0.4 || part === 'wall' && (r < g.Ri || r > g.Rb)) continue;
        if ((part === 'body' || part === 'cap') && inHole(g, z, r, phi)) continue;
        peak = { v, z, r, phi, edge: part === 'wall' || part === 'webWall' };
      }
    }
    postMessage({ type: 'values', values, peak }, buffers);
  },
  async step({ params, wasm }) {
    if (!oc) { oc = await initOC({ instantiateWasm: (imports, done) => { WebAssembly.instantiate(wasm, imports).then(m => done(m.instance), e => postMessage({ type: 'error', message: String(e) })); return {}; }, print() {}, printErr() {} }); setOC(oc); }
    const r = evaluate(params), { text, volume } = await stepFile(r);
    postMessage({ type: 'step', text, volume, expect: r.volume });
  },
};
onmessage = async e => { try { await jobs[e.data.type](e.data); } catch (err) { postMessage({ type: 'error', message: String(err?.message || err) }); } };
