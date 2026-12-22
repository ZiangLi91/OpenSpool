// 图纸和加工面板。
import { drawingSheet, sheetToDXF, sheetToPDF, sheetToSVG } from '../cad/sheet.js';
import { MACHINES, post } from '../cam/machines.js';
import { SETUP, makePrograms } from '../cam/paths.js';
import { verify } from '../cam/verify.js';
import { el, group, numberRow, pickRow, save, startWorker, store } from './dom.js';
import { zip } from './zip.js';

const $ = id => document.getElementById(id);
const OPS = { 1001: '工序 10：车第一面（外圆、轴孔、线槽、右内腔、切断）', 1002: '工序 20：调头车第二面（端面、左内腔）', 1003: '工序 30：铣腹板', 1004: '工序 40：第四轴钻杯壁孔' };

export function makePanel(host, { spool }) {
  const [info, keepInfo] = store('openspool-sheet-v1', { name: '水滴轮线杯', number: 'OS-001' });
  const [cam, keepCam] = store('openspool-cam-v1', { ...SETUP, brand: 'fanuc', control: '0i' });
  if (!MACHINES[cam.brand]) cam.brand = 'fanuc';
  if (!MACHINES[cam.brand].controls[cam.control]) cam.control = Object.keys(MACHINES[cam.brand].controls)[0];
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const sheet = () => drawingSheet(spool(), { ...info, date: today() }), file = x => `${(info.number || 'OpenSpool').replace(/[^\w\u4e00-\u9fff-]+/g, '_')}.${x}`;
  const button = (text, onclick, cls = '') => el('button', { type: 'button', textContent: text, onclick, className: cls });

  // 图纸
  const drawMsg = el('p', { className: 'note' }); drawMsg.setAttribute('role', 'status');
  const textRow = (key, label) => { const i = el('input', { id: `x-${key}`, value: info[key], maxLength: 30 }); i.onchange = () => { info[key] = i.value.trim(); keepInfo(); }; return el('div', { className: 'row text' }, el('label', { textContent: label, htmlFor: i.id }), i); };
  let wasm = null, cad = null;
  const step = button('STEP 三维模型', async () => {
    step.disabled = true; drawMsg.textContent = '正在生成 STEP，第一次大约需要几秒…'; drawMsg.classList.remove('bad');
    const done = (text, bad) => { step.disabled = false; drawMsg.textContent = text; drawMsg.classList.toggle('bad', !!bad); };
    try {
      if (!wasm) { const bin = Uint8Array.from(atob($('cad-wasm').textContent), c => c.charCodeAt(0)); wasm = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); }
      const fresh = !cad;
      const name = file('step'), on = d => {
        if (d.type !== 'step') { cad?.terminate(); cad = null; return done(`STEP 生成失败：${d.message}`, true); }
        const off = Math.abs(d.volume / d.expect - 1);
        if (off > 0.002) return done('STEP 模型的体积和计算值对不上，没有保存。请调整尺寸后再试。', true);
        save(new Blob([d.text], { type: 'model/step' }), name); done(`已保存 ${name}，体积与计算值相差 ${(off * 100).toFixed(3)}%。`);
      };
      if (fresh) cad = startWorker(on); else cad.onmessage = e => on(e.data);
      cad.postMessage({ type: 'step', params: spool().params, wasm: fresh ? wasm : null });
    } catch (e) { done(`STEP 生成失败：${e.message}`, true); }
  });
  $('sheetClose').onclick = () => $('sheet').close();
  host.append(group('工程图', textRow('name', '名称'), textRow('number', '图号'),
    el('div', { className: 'actions' },
      button('预览图纸', () => { $('sheetView').innerHTML = sheetToSVG(sheet()); $('sheet').showModal(); }),
      button('PDF 图纸', async () => { save(await sheetToPDF(sheet()), file('pdf')); drawMsg.textContent = `已保存 ${file('pdf')}。`; }, 'primary'),
      button('DXF（1:1）', () => { save(new Blob([sheetToDXF(sheet())], { type: 'image/vnd.dxf' }), file('dxf')); drawMsg.textContent = `已保存 ${file('dxf')}。`; }), step),
    drawMsg, el('p', { className: 'hint', textContent: '公差、粗糙度和跳动是建议值，投产前请和加工厂确认。' })));

  // 加工程序
  let sheets = [], output = null, agreed = false;
  const list = el('div'), warn = el('div'), zipBtn = button('下载全部程序（ZIP）', () => save(zip([...output.files.filter(f => f.ok).map(f => [f.name, f.text]), ['工艺说明.txt', guide()]]), file('zip')), 'primary');
  const agree = el('input', { type: 'checkbox', id: 'x-agree' });
  agree.onchange = () => { agreed = agree.checked; gate(); };
  const controlHost = el('div'), dirty = () => { keepCam(); agreed = agree.checked = false; output = null; render(); };
  const controls = () => controlHost.replaceChildren(pickRow('控制系统', 'x-control', Object.entries(MACHINES[cam.brand].controls).map(([k, v]) => [k, v[0]]), cam.control, v => { cam.control = v; dirty(); }));
  const label = () => `${MACHINES[cam.brand].name}，${MACHINES[cam.brand].controls[cam.control][0]}`;
  const gate = () => { for (const b of sheets) b.disabled = !agreed; zipBtn.disabled = !agreed || !output?.files.some(f => f.ok); };
  const detail = v => v.problems ? `从毛坯开始模拟整道工序：${v.problems.join('；') || '没有撞料，没有切进成品'}${v.ok && f1(v) ? '，轴孔贯通，工件已切断' : ''}` : v.type === 'web' ? '腹板位置、切穿深度，以及轮毂和杯壁的避让' : v.type === 'barrel' ? '杯壁孔位置、深度和避让' : `${v.type === 'groove' ? '线槽' : '端面和内腔'}：过切最多 ${v.gouge.toFixed(3)} mm，残留最多 ${v.left.toFixed(3)} mm`;
  const f1 = v => v.op.startsWith('OP10');
  const guide = () => ['OpenSpool 工艺说明', `机床：${label()}`, `毛坯直径：${output.stock} mm`, '', '这些程序只在软件里验算过刀路，没有在任何真实控制系统或机床上运行过。', '上机前必须：用机床自己的仿真检查；核对刀具、刀补、工件零点和装夹；单段空跑；先用便宜材料试切。', '软件没有检查刀柄、夹具、机床行程和切削力。', '',
    ...output.files.flatMap(f => [`${f.name}  ${OPS[f.program.number]}`, ...f.program.notes.map(n => `  ${n}`), ...f.program.ops.map(o => `  T${o.tool}  ${o.name}  ${o.desc}  S${o.rpm}`), '']), ...output.warnings].join('\r\n');
  const generate = () => {
    const m = makePrograms(spool(), cam), dialect = MACHINES[cam.brand].controls[cam.control][1];
    const files = m.programs.flatMap(p => { const f = post(p, dialect, m.setup); if (!f) return []; const checks = verify(p, f.text, spool()); return [{ ...f, program: p, checks, ok: checks.every(c => c.ok) }]; });
    output = { files, warnings: m.warnings, stock: m.stock, skipped: m.programs.length - files.length }; render();
  };
  const gen = button('生成加工程序', () => { gen.disabled = true; gen.textContent = '正在生成并验算…'; setTimeout(() => { try { generate(); } catch (e) { warn.replaceChildren(el('p', { className: 'note bad', textContent: `生成失败：${e.message}` })); } gen.disabled = false; gen.textContent = '生成加工程序'; }, 30); }, 'primary');
  function render() {
    sheets = []; agreeRow.hidden = zipBtn.hidden = !output;
    if (!output) { list.replaceChildren(); warn.replaceChildren(); return; }
    warn.replaceChildren(...[...output.warnings, ...output.skipped ? ['海德汉这里只用于铣床，工序 10 和 20 的车削请换一个有车床的品牌生成。'] : []].map(t => el('p', { className: 'note bad', textContent: t })));
    list.replaceChildren(...output.files.map(f => {
      const pre = el('pre', { textContent: f.text, hidden: true, tabIndex: 0 }), see = button('查看', () => { pre.hidden = !pre.hidden; see.textContent = pre.hidden ? '查看' : '收起'; });
      const b = button('下载', () => save(new Blob([f.text], { type: 'text/plain' }), f.name)); if (f.ok) sheets.push(b); else b.disabled = true;
      return el('div', { className: 'prog' }, el('h3', { textContent: OPS[f.program.number] }), el('p', { textContent: `${f.name}，${f.text.split('\n').length} 行，${f.program.ops.length} 把刀` }),
        ...f.checks.map(c => el('p', { className: c.ok ? '' : 'bad', textContent: `${c.ok ? '软件验算通过' : '验算未通过，不能下载'}。${detail(c)}` })), el('div', { className: 'actions' }, b, see), pre);
    }));
    gate();
  }
  const row = f => numberRow(cam, f, dirty);
  const cool = el('input', { type: 'checkbox', id: 'x-coolant', checked: cam.coolant }); cool.onchange = () => { cam.coolant = cool.checked; dirty(); };
  const offsetRow = pickRow('工件坐标系', 'x-offset', ['G54', 'G55', 'G56', 'G57'].map(v => [v, v]), cam.offset, v => { cam.offset = v; dirty(); });
  const presetNote = el('p', { className: 'note bad', textContent: '海德汉不用 G54。程序不会切换原点，运行前请先在机床上激活正确的预设点。' });
  const agreeRow = el('div', { className: 'row check', id: 'x-agree-row', hidden: true }, agree, el('label', { htmlFor: 'x-agree', textContent: '我已核对刀具、毛坯和装夹，并会先仿真、单段空跑再加工' }));
  host.append(group('加工程序',
    pickRow('机床品牌', 'x-brand', Object.entries(MACHINES).map(([k, v]) => [k, v.name]), cam.brand, v => { cam.brand = v; cam.control = Object.keys(MACHINES[v].controls)[0]; controls(); zero(); dirty(); }), controlHost,
    el('p', { className: 'hint', textContent: '需要一台数控车床和一台带第四轴的铣床，共四道工序。' })),
  group('毛坯、刀具和装夹（请按你的机床填写）',
    row(['stock', '毛坯直径（0 为自动）', 0, 80, 'mm']), row(['grooveW', '外圆切槽刀宽', 0.5, 5, 'mm']), row(['faceW', '端面槽刀宽', 0.5, 5, 'mm']), row(['noseR', '刀尖圆角', 0.05, 1, 'mm']), row(['partW', '切断刀宽', 1, 4, 'mm']),
    row(['maxRpm', '车床最高转速', 500, 20000, 'rpm', 0]), row(['millRpm', '铣床最高转速', 500, 60000, 'rpm', 0]), row(['speed', '切削速度比例', 20, 150, '%', 0]),
    row(['safeX', '车床换刀位置 X（直径）', 60, 400, 'mm']), row(['safeZ', '安全高度 Z', 30, 400, 'mm']),
    offsetRow, presetNote,
    el('div', { className: 'row check' }, cool, el('label', { htmlFor: 'x-coolant', textContent: '开切削液（M8）' })),
    el('div', { className: 'actions' }, gen), warn, agreeRow, el('div', { className: 'actions' }, zipBtn), list,
    el('p', { className: 'note bad', textContent: '这些程序只在软件里验算过刀路，没有在真实机床上运行过，不能直接上机。软件不检查刀柄、卡盘、芯轴夹具、机床行程和切削力。切削参数是起步用的假设值。' })));
  const zero = () => { offsetRow.hidden = cam.brand === 'heidenhain'; presetNote.hidden = !offsetRow.hidden; };
  controls(); zero(); render();
  return { changed() { if (output) { output = null; agreed = agree.checked = false; render(); } drawMsg.textContent = ''; } };
}
