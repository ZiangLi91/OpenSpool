import { DEFAULTS, LINES, MATERIALS, diameterToGauge, WEB_STYLES, evaluate, solveBarrel } from '../core/spool.js';
import { createScene } from './scene.js';
import { drawSection } from './section.js';
import { stressPanel } from './stress.js';
import { makePanel } from './make.js';

const $ = id => document.getElementById(id);
const mm = (key, label, min, max, step = 0.1) => ({ key, label, min, max, step, unit: 'mm' });
const GROUPS = [
  ['线容量', [
    { key: 'capacity', label: '目标线容量', min: 10, max: 300, step: 1, unit: 'm' },
    { hint: 'capacity' },
    { key: 'lineType', label: '鱼线种类', options: LINES }, mm('lineD', '线径', 0.06, 0.5, 0.005), { hint: 'gauge' },
    mm('rimGap', '线面离边缘', 0.3, 4),
    { key: 'packing', label: '绕线填充系数（假设）', min: 0.5, max: 0.9, step: 0.01, unit: '' },
  ]],
  ['外形', [mm('D', '外径', 26, 44), mm('W', '总宽', 16, 32), mm('d', '底径', 14, 42, 0.05),
    { key: 'taper', label: '侧边倾角', min: 0, max: 20, step: 0.5, unit: '°' }]],
  ['R 角', [mm('rRoot', '槽底 R 角', 0, 6), mm('rBack', '背面 R 角', 0, 6), mm('rWeb', '腹板 R 角', 0, 3), mm('rRim', '边缘 R 角', 0, 1, 0.05)]],
  ['壁厚', [mm('tWall', '杯壁厚', 0.3, 2.5, 0.05), mm('tFlange', '侧边厚', 0.4, 2.5, 0.05), mm('tWeb', '腹板厚', 0.5, 3, 0.05)]],
  ['杯壁打孔', [mm('holeD', '杯壁孔径', 1, 6), { key: 'holeN', label: '每圈孔数', min: 0, max: 40, step: 1, unit: '个' },
    { key: 'holeRows', label: '每侧排数', min: 0, max: 4, step: 1, unit: '排' }, { key: 'stagger', label: '相邻两排错开', check: true }]],
  ['腹板', [{ key: 'webStyle', label: '腹板样式', options: WEB_STYLES },
    mm('webHoleD', '腹板孔径', 1, 10), { key: 'webHoleN', label: '腹板孔数', min: 0, max: 12, step: 1, unit: '个' },
    { key: 'postN', label: '柱子数量', min: 3, max: 12, step: 1, unit: '根' }, mm('postW', '柱子宽度', 0.8, 8), mm('postR', '柱子根部 R 角', 0.2, 4)]],
  ['轮毂和轴', [mm('webZ', '腹板位置（0 为居中）', -10, 10), mm('hubD', '轮毂外径', 4, 14), mm('hubL', '轮毂长度', 2, 20),
    mm('shaftD', '轴径', 1.5, 6), mm('shaftL', '轴长', 10, 70, 0.5), { note: '轴按不锈钢 7.8 g/cm³ 的实心圆柱计算，不含轴承、磁铁和离心刹车件。' }]],
  ['材料', [{ key: 'material', label: '线杯材料', options: MATERIALS }]],
];
const FIELDS = GROUPS.flatMap(g => g[1]).filter(f => f.key);
const COLORS = [['红', '#b3171c'], ['金', '#c08a2e'], ['蓝', '#17529e'], ['黑', '#2b2d30'], ['银', '#c3c8ca']];

// 保存与读取（浏览器禁用存储时忽略）
const KEY = 'openspool-v1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const saved = load(), params = { ...DEFAULTS };
for (const f of FIELDS) {
  const v = saved.params?.[f.key];
  if (f.key === 'capacity' || v === undefined) continue;
  if (f.options ? Object.hasOwn(f.options, v) : f.check ? typeof v === 'boolean' : Number.isFinite(v) && v >= f.min && v <= f.max) params[f.key] = v;
}
const view = { full: saved.view?.full !== false, cut: saved.view?.cut === true };
let color = COLORS.find(c => c[1] === saved.color)?.[1] || COLORS[0][1], pinned = null, good = null, capacityNote = '';
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ params, view, color })); } catch { /* 忽略 */ } };

// 控件
for (const [name, items] of GROUPS) {
  const set = document.createElement('fieldset'), legend = document.createElement('legend');
  legend.textContent = name; set.append(legend);
  for (const f of items) {
    if (f.hint || f.note) {
      const p = document.createElement('p'); p.className = 'hint'; p.textContent = f.note || '';
      if (f.hint) p.id = `hint-${f.hint}`;
      set.append(p); continue;
    }
    const row = document.createElement('div'), label = document.createElement('label');
    label.textContent = f.label; label.htmlFor = `f-${f.key}`; row.className = 'row'; row.id = `row-${f.key}`;
    if (f.options) {
      row.classList.add('pick');
      const s = document.createElement('select'); s.id = `f-${f.key}`;
      for (const k in f.options) s.append(new Option(f.options[k].rho ? `${f.options[k].name}（${f.options[k].rho.toFixed(2)}）` : f.options[k].name, k));
      s.onchange = () => { params[f.key] = s.value; refresh(); };
      row.append(label, s);
    } else if (f.check) {
      row.classList.add('check');
      const c = document.createElement('input'); c.type = 'checkbox'; c.id = `f-${f.key}`;
      c.onchange = () => { params[f.key] = c.checked; refresh(); };
      row.append(c, label);
    } else {
      const num = document.createElement('input'), range = document.createElement('input'), unit = document.createElement('span');
      num.type = 'number'; range.type = 'range'; num.id = `f-${f.key}`; range.id = `r-${f.key}`;
      range.setAttribute('aria-label', f.label); unit.textContent = f.unit;
      for (const i of [num, range]) { i.min = f.min; i.max = f.max; i.step = f.step; }
      num.step = 'any';
      const input = v => {
        if (!Number.isFinite(v)) return refresh();
        v = Math.min(f.max, Math.max(f.min, v));
        if (f.step === 1) v = Math.round(v);
        if (f.key === 'capacity') setCapacity(v); else { params[f.key] = v; capacityNote = ''; refresh(); }
      };
      range.oninput = () => input(range.valueAsNumber);
      num.onchange = () => input(num.valueAsNumber);
      row.append(label, num, unit, range);
    }
    set.append(row);
  }
  $('controls').append(set);
}
$('controls').onsubmit = e => e.preventDefault();

function setCapacity(target) {
  const s = solveBarrel(params, target);
  if (!s) return refresh();
  params.d = s.d;
  const got = evaluate(params);
  capacityNote = got.ok && Math.abs(got.line.length - target) > 0.5
    ? `现有外形做不到 ${target} m，最接近的是 ${got.line.length.toFixed(0)} m。可以改外径、总宽或线径。` : '';
  refresh();
}

const tidy = (v, step) => String(+v.toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0));
function syncControls(r) {
  for (const f of FIELDS) {
    const e = $(`f-${f.key}`), v = f.key === 'capacity' ? r?.line.length : params[f.key];
    if (v === undefined) continue;
    if (f.check) e.checked = v;
    else if (f.options) e.value = v;
    else { e.value = tidy(v, f.step); $(`r-${f.key}`).value = v; }
  }
  for (const k of ['webHoleD', 'webHoleN', 'postN', 'postW', 'postR']) $(`row-${k}`).hidden = (params.webStyle === 'posts') === k.startsWith('web');
  $('hint-capacity').textContent = capacityNote || '拖动后会自动改底径，其他尺寸不变。';
  $('hint-capacity').classList.toggle('key', !!capacityNote);
  $('hint-gauge').textContent = `约相当于 ${diameterToGauge(params.lineD).toFixed(1)} 号线（1 号按 0.165 mm 换算，各品牌有差异）`;
}

const NUMBERS = [
  ['线杯重量', 'g', 2, r => r.cup.mass, r => `连轴 ${r.empty.mass.toFixed(2)} g`],
  ['空杯转动惯量', 'g·cm²', 2, r => r.empty.J, () => '含轴'],
  ['线容量', 'm', 0, r => r.line.length, r => `⌀${tidy(r.params.lineD, 0.005)} mm`],
  ['满线重量', 'g', 2, r => r.full.mass, r => `其中线 ${r.line.mass.toFixed(2)} g`],
  ['满线转动惯量', 'g·cm²', 2, r => r.full.J, r => `其中线 ${r.line.J.toFixed(2)}`],
  ['最薄壁厚', 'mm', 2, r => r.minWall, r => `在${{ shell: '杯壳', web: '腹板', hub: '轮毂' }[Object.keys(r.walls).find(k => r.walls[k] === r.minWall)]}，不含孔边`],
];
function showNumbers(r) {
  $('numbers').replaceChildren(...NUMBERS.map(([name, unit, digits, get, sub]) => {
    const box = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    const small = document.createElement('small'), i = document.createElement('i');
    dt.textContent = name; dd.textContent = get(r).toFixed(digits); small.textContent = unit;
    let text = sub(r);
    if (pinned) { const pct = (get(r) / get(pinned) - 1) * 100; text = `基准 ${get(pinned).toFixed(digits)}，${Math.abs(pct) < 0.05 ? '相同' : (pct > 0 ? '+' : '−') + Math.abs(pct).toFixed(1) + '%'}`; }
    i.textContent = text; dd.append(small); box.append(dt, dd, i); return box;
  }));
  $('unpin').hidden = !pinned;
}

let stress = { changed() {} }, make = stress;
let scene = null;
try { scene = createScene($('view')); } catch (e) { console.error(e); $('view').textContent = '浏览器不支持 WebGL，无法显示三维预览。计算和剖面图仍可使用。'; }

function refresh() {
  const r = evaluate(params);
  syncControls(r.ok ? r : null);
  $('problem').hidden = r.ok;
  $('results').style.opacity = r.ok ? '' : 0.35;
  $('problem').textContent = r.ok ? '' : `${r.errors.join(' ')} 画面和数字仍是上一个可行的方案。`;
  if (r.ok) {
    good = r; showNumbers(r); drawSection($('section'), r, view.full); scene?.update(r); stress.changed(r); make.changed(r);
    $('warnings').replaceChildren(...r.warnings.map(w => Object.assign(document.createElement('li'), { textContent: w })));
  }
  save();
}
function applyView() {
  $('showEmpty').setAttribute('aria-pressed', !view.full); $('showFull').setAttribute('aria-pressed', view.full);
  $('cut').setAttribute('aria-pressed', view.cut);
  scene?.setView(view); if (good) drawSection($('section'), good, view.full); save();
}
$('showEmpty').onclick = () => { view.full = false; applyView(); };
$('showFull').onclick = () => { view.full = true; applyView(); };
$('cut').onclick = () => { view.cut = !view.cut; applyView(); };
$('reset').onclick = () => scene?.home();
$('pin').onclick = () => { pinned = good; if (good) showNumbers(good); };
$('unpin').onclick = () => { pinned = null; if (good) showNumbers(good); };
for (const [name, hex] of COLORS) {
  const b = document.createElement('button'); b.style.background = hex; b.title = name; b.setAttribute('aria-label', name);
  b.onclick = () => { color = hex; paint(); save(); };
  $('colors').append(b);
}
const paint = () => { scene?.setColor(color); [...$('colors').children].forEach((b, i) => b.setAttribute('aria-pressed', COLORS[i][1] === color)); };
const restore = document.createElement('button');
restore.type = 'button'; restore.textContent = '恢复默认尺寸'; restore.style.marginTop = '14px';
restore.onclick = () => { Object.assign(params, DEFAULTS); capacityNote = ''; refresh(); };
$('controls').append(restore);
stress = stressPanel($('panel-stress'), { scene: () => scene, spool: () => good, showEmpty: () => { if (view.full) { view.full = false; applyView(); } } });
make = makePanel($('panel-make'), { spool: () => good });
const tabs = [...document.querySelectorAll('#tabs button')];
for (const b of tabs) b.onclick = () => { for (const t of tabs) { t.setAttribute('aria-selected', t === b); $(t.getAttribute('aria-controls')).hidden = t !== b; } };
paint(); refresh(); applyView();
