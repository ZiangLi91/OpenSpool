// 应力面板：载荷输入、后台求解、云图和结果。
import { MATERIALS } from '../core/spool.js';
import { LOADS } from '../fem/spool.js';
import { gradient } from './colors.js';
import { el, group, numberRow, pickRow, startWorker, store } from './dom.js';

export function stressPanel(host, { scene, spool, showEmpty }) {
  const [state, keep] = store('openspool-stress-v1', { ...LOADS, scale: 'peak', quality: 1 });
  let worker = null, result = null, busy = false;
  const legend = document.getElementById('legend'), run = el('button', { type: 'button', className: 'primary', textContent: '开始计算' });
  const clear = el('button', { type: 'button', textContent: '关闭云图', hidden: true }), bar = el('progress', { max: 1, value: 0, hidden: true }), msg = el('p', { className: 'note' }), facts = el('dl', { className: 'facts', hidden: true });
  msg.setAttribute('role', 'status'); bar.setAttribute('aria-label', '计算进度');
  const stale = text => { worker?.terminate(); worker = null; busy = false; bar.hidden = true; run.disabled = false; if (result) scene()?.hideStress(); result = null; legend.hidden = facts.hidden = clear.hidden = true; msg.textContent = text; };
  const edited = () => { keep(); if (busy || result) stale('载荷已改，请重新计算。'); };
  const where = p => {
    const g = spool().geom, q = spool().params;
    const part = p.r > g.Rb + 0.05 ? '侧边' : p.r > g.Ri - 0.05 ? '杯壁' : p.z > g.w0 - 0.05 && p.z < g.w1 + 0.05 && p.r > q.hubD / 2 + 0.05 ? (g.web.style === 'posts' ? '腹板柱子' : '腹板') : p.r > q.hubD / 2 + 0.05 ? '内侧 R 角' : '轮毂';
    return part + (p.edge ? (part === '腹板柱子' ? '边缘' : '孔边') : '');
  };
  function show() {
    const { values, peak, solved } = result, max = state.scale === 'yield' ? solved.yield : peak.v, factor = solved.yield / peak.v;
    showEmpty(); scene()?.showStress(values, max, peak);
    document.getElementById('bar').style.background = gradient;
    document.getElementById('ticks').replaceChildren(...[0, 0.25, 0.5, 0.75, 1].map(t => el('span', { textContent: (max * t).toFixed(max < 20 ? 1 : 0) })));
    legend.hidden = facts.hidden = clear.hidden = false;
    const rows = [['最大应力', `${peak.v.toFixed(0)} MPa`], ['位置（黑点）', where(peak)], [`屈服强度（${MATERIALS[spool().params.material].name}）`, `${solved.yield} MPa`], ['安全系数', factor.toFixed(2)], ['最大变形', `${(solved.uMax * 1000).toFixed(1)} µm`], ['槽底受到的绕线压力', `${solved.pressure.toFixed(1)} MPa`]];
    facts.replaceChildren(...rows.flatMap(([a, b]) => [el('dt', { textContent: a }), el('dd', { textContent: b })]));
    msg.textContent = factor < 1 ? '最大应力超过了屈服强度，这个位置会先变形。' : factor < 1.5 ? '安全余量偏小。可以加大 R 角或壁厚后再算一次。' : '在这组假设载荷下没有超过屈服强度。';
    msg.classList.toggle('bad', factor < 1.5);
  }
  run.onclick = () => {
    const r = spool(); if (!r || !scene()) { msg.textContent = '无法显示三维预览，不能生成云图。'; return; }
    stale('正在准备…'); busy = true; run.disabled = true; bar.hidden = false; bar.value = 0; msg.classList.remove('bad');
    let solved;
    worker = startWorker(d => {
      if (d.type === 'progress') { bar.value = d.v; msg.textContent = `${d.text}…`; }
      else if (d.type === 'solved') { solved = d; worker.postMessage({ type: 'sample', points: scene().stressPoints(d) }); }
      else if (d.type === 'values') { result = { values: d.values, peak: d.peak, solved }; busy = false; run.disabled = false; bar.hidden = true; worker.terminate(); worker = null; show(); }
      else { stale(`计算失败：${d.message}`); msg.classList.add('bad'); }
    });
    worker.postMessage({ type: 'stress', params: r.params, loads: state, quality: state.quality });
  };
  clear.onclick = () => stale('');
  const row = f => numberRow(state, f, edited);
  host.append(
    group('载荷（都是假设值，请按实际情况改）',
      row(['windTension', '绕线张力', 0, 50, 'N']), row(['keep', '张力保留系数', 0, 1, '']), row(['sidePressure', '侧边压力系数', 0, 1, '']),
      row(['pull', '鱼线拉力', 0, 300, 'N', 1]), row(['rpm', '转速', 0, 60000, 'rpm', 0]),
      el('p', { className: 'hint', textContent: '张力保留系数：外层线压紧后，内层线会松一些。侧边压力系数：线对侧边的压力占槽底压力的比例。' })),
    group('显示',
      pickRow('颜色上限', 'x-scale', [['peak', '最大应力'], ['yield', '材料屈服强度']], state.scale, v => { state.scale = v; keep(); if (result) show(); }),
      pickRow('网格', 'x-quality', [['1', '标准'], ['1.4', '精细（更慢）']], String(state.quality), v => { state.quality = +v; edited(); }),
      el('div', { className: 'actions' }, run, clear), bar, msg, facts),
    el('p', { className: 'note', textContent: '橘色是应力集中的位置，蓝色是应力低的位置。计算假设材料不屈服、绕线压力均匀、轴孔完全固定，没有计入单侧拉力造成的弯曲、轴承和轴的变形、冲击和疲劳。柱子根部的数值受网格影响，可能有约 15% 的误差。结果用来比较方案，不能代替实物测试。' }));
  return { changed() { if (busy || result) stale('尺寸已改，请重新计算。'); } };
}
