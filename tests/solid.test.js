import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init from 'replicad-opencascadejs';
import { evaluate } from '../src/core/spool.js';
import { LOADS, simulate, stressField } from '../src/fem/spool.js';
import { setOC, stepFile } from '../src/cad/solid.js';

test('STEP 模型体积与计算值一致', async () => {
  setOC(await init({ wasmBinary: readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)), print() {}, printErr() {} }));
  for (const q of [{}, { webStyle: 'posts' }]) { const r = evaluate(q), s = await stepFile(r); assert.ok(Math.abs(s.volume / r.volume - 1) < 1e-4); assert.match(s.text, /^ISO-10303-21/); }
});
test('应力与载荷成正比，且反向扭转对称', () => {
  const r = evaluate({ holeN: 0, webHoleN: 0 }), one = { ...LOADS, windTension: 0, pull: 50 };
  const a = stressField(simulate(r, one)), b = stressField(simulate(r, { ...one, pull: 100 })), q = [0, (r.geom.Rb + r.geom.Ri) / 2];
  const sa = a.at(a.locate(...q), 0.3), sb = b.at(b.locate(...q), 0.3);
  assert.ok(sa > 0 && Math.abs(sb / sa - 2) < 1e-3);
});
test('实心腹板受扭：剪应力符合平衡 τ = T / (2π r² t)', () => {
  const r = evaluate({ holeN: 0, webHoleN: 0 }), pull = 50, f = stressField(simulate(r, { ...LOADS, windTension: 0, pull }));
  const q = 8.5, T = pull * r.geom.rFill, tau = T / (2 * Math.PI * q * q * r.params.tWeb), mises = f.at(f.locate((r.geom.w0 + r.geom.w1) / 2, q), 0.2);
  assert.ok(Math.abs(mises / (Math.sqrt(3) * tau) - 1) < 0.03, `${mises} 与 ${Math.sqrt(3) * tau}`);
});
