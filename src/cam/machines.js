// 机床品牌、控制系统和程序格式。同一格式族内的控制系统基本指令相同，这里只用基本指令，不用固定循环。
export const MACHINES = {
  fanuc: { name: '发那科 FANUC', controls: { '0i': ['0i-TF / 0i-MF', 'fanuc'], '30i': ['30i / 31i / 32i', 'fanuc'] } },
  siemens: { name: '西门子 SIEMENS', controls: { '828d': ['SINUMERIK 828D', 'siemens'], '840d': ['SINUMERIK 840D sl', 'siemens'], one: ['SINUMERIK ONE', 'siemens'] } },
  mitsubishi: { name: '三菱 MITSUBISHI', controls: { m80: ['M80 / M800', 'fanuc'], m70: ['M70 / M700', 'fanuc'] } },
  mazak: { name: '马扎克 MAZAK', controls: { smooth: ['Smooth 系列（EIA/ISO）', 'fanuc'], matrix: ['Matrix 系列（EIA/ISO）', 'fanuc'] } },
  haas: { name: '哈斯 HAAS', controls: { ngc: ['NGC 新一代控制', 'haas'] } },
  heidenhain: { name: '海德汉 HEIDENHAIN（仅铣床）', controls: { tnc640: ['TNC 640 / 620', 'heidenhain'], tnc7: ['TNC7', 'heidenhain'] } },
  gsk: { name: '广州数控 GSK', controls: { '980': ['980T 系列（车）/ 218M 系列（铣）', 'gsk'], '25i': ['25i / 988T', 'gsk'] } },
  hnc: { name: '华中数控 HNC', controls: { '8': ['HNC-808 / 818 / 848', 'hnc'] } },
  syntec: { name: '新代 SYNTEC', controls: { '22': ['22 / 220 系列', 'fanuc'], '6': ['6 / 21 系列', 'fanuc'] } },
};
const n3 = v => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
const EXT = { fanuc: '.nc', haas: '.nc', gsk: '.CNC', hnc: '', siemens: '.MPF', heidenhain: '.H' };

/**
 * 把与控制系统无关的程序写成文本。
 * program: {kind:'lathe'|'mill', number, title, ops:[{tool, name, desc, rpm, moves:[{g,x,y,z,a,i,j,f}]}]}
 */
export function post(program, dialect, setup) {
  const lathe = program.kind === 'lathe';
  if (lathe && dialect === 'heidenhain') return null;
  if (dialect === 'heidenhain') return klartext(program, setup);
  const S = dialect === 'siemens', out = [], note = s => S ? `; ${s}` : `(${s.replace(/[()]/g, ' ')})`;
  const cool = setup.coolant ? 'M8' : null, id = String(program.number);
  if (S) out.push(note(`OPENSPOOL ${program.title}`));
  else if (dialect === 'hnc') out.push(`%${id}`, note(`OPENSPOOL ${program.title}`));
  else out.push('%', `O${dialect === 'haas' ? id.padStart(5, '0') : id}`, note(`OPENSPOOL ${program.title}`));
  out.push(note('NOT PROVEN ON A MACHINE - SIMULATE AND DRY RUN FIRST'), ...program.notes.map(note));
  if (lathe) out.push(S ? 'G18 G40 G710 G90 G94 DIAMON' : dialect === 'hnc' ? 'G21 G40 G90 G94 G36' : 'G21 G40 G98');
  else out.push(S ? 'G17 G40 G710 G90 G94' : 'G17 G21 G40 G49 G80 G90 G94');
  for (const op of program.ops) {
    const t = op.tool, tt = String(t).padStart(2, '0');
    out.push('', note(`T${tt} ${op.name}`), note(op.desc), 'M0');
    if (lathe) {
      out.push(S ? `T${t} D1` : `T${tt}${tt}`, setup.offset, `G0 X${n3(setup.safeX)}`, `G0 Z${n3(setup.safeZ)}`, `G97 S${op.rpm} M3`);
      if (cool) out.push(cool);
    } else {
      if (S) out.push(`T${t}`, 'M6', 'D1', setup.offset, `G0 Z${n3(setup.safeZ)}`); else out.push('G91 G28 Z0', 'G90', `T${t} M6`, setup.offset);
      out.push(`S${op.rpm} M3`);
      if (cool) out.push(cool);
    }
    let last = lathe ? { x: setup.safeX / 2, z: setup.safeZ } : S ? { z: setup.safeZ } : {}, first = true;
    for (const m of op.moves) {
      const w = [`G${m.g}`];
      if (!lathe && first && !S) { // 先在安全高度建立刀长补偿
        const at = op.moves.find(q => q.z !== undefined).z;
        if (m.a !== undefined) w.push(`A${n3(m.a)}`);
        out.push(`${w.join(' ')} X${n3(m.x)} Y${n3(m.y)}`, `G43 H${t} Z${n3(Math.max(at, setup.safeZ))}`);
        last = { x: m.x, y: m.y, a: m.a, z: Math.max(at, setup.safeZ) }; first = false; continue;
      }
      if (lathe && first) { out.push(`G0 Z${n3(m.z)}`, `G0 X${n3(2 * m.x)}`); last = { x: m.x, z: m.z }; first = false; continue; } // 先走 Z 再走 X，不走斜线
      first = false;
      const arc = m.g > 1;
      for (const k of ['a', 'x', 'y', 'z']) if (m[k] !== undefined && (arc && k !== 'z' && k !== 'a' || last[k] === undefined || n3(m[k]) !== n3(last[k]))) { w.push(`${k.toUpperCase()}${n3(lathe && k === 'x' ? 2 * m[k] : m[k])}`); last[k] = m[k]; }
      if (arc) w.push(`I${n3(m.i)}`, `J${n3(m.j)}`);
      if (w.length === 1) continue;
      if (m.f && m.f !== last.f) { w.push(`F${Math.round(m.f)}`); last.f = m.f; }
      out.push(w.join(' '));
    }
    if (lathe) out.push(`G0 X${n3(setup.safeX)}`, `G0 Z${n3(setup.safeZ)}`); else out.push(S ? `G0 Z${n3(setup.safeZ)}` : 'G91 G28 Z0', ...S ? [] : ['G90']);
    if (cool) out.push('M9');
    out.push('M5');
  }
  out.push('M30'); if (!S && dialect !== 'hnc') out.push('%');
  return { name: `${S ? 'OS' : 'O'}${id}${EXT[dialect]}`, text: out.join('\r\n') + '\r\n' };
}

const sg = v => (n3(v)[0] === '-' ? '' : '+') + n3(v);
function klartext(program, setup) {
  const id = `OS${program.number}`, L = [`BEGIN PGM ${id} MM`, `; OPENSPOOL ${program.title}`, '; NOT PROVEN ON A MACHINE - SIMULATE AND DRY RUN FIRST', ...program.notes.map(s => `; ${s}`), '; ACTIVATE THE WORK PRESET BEFORE START - THIS PROGRAM DOES NOT SET IT'];
  for (const op of program.ops) {
    L.push(`; ${op.name}`, `; ${op.desc}`, 'STOP', `TOOL CALL ${op.tool} Z S${op.rpm}`, `L Z${sg(setup.safeZ)} R0 FMAX M3`);
    if (setup.coolant) L.push('M8');
    let p = { z: setup.safeZ };
    for (const m of op.moves) {
      const q = { ...p, ...Object.fromEntries(['x', 'y', 'z', 'a'].filter(k => m[k] !== undefined).map(k => [k, m[k]])) };
      const F = m.g ? ` F${Math.round(m.f || p.f)}` : ' FMAX';
      if (m.g > 1) {
        L.push(`CC X${sg(p.x + m.i)} Y${sg(p.y + m.j)}`, `C X${sg(q.x)} Y${sg(q.y)} DR${m.g === 3 ? '+' : '-'} R0${F}`);
      } else {
        const w = ['x', 'y', 'z', 'a'].filter(k => q[k] !== undefined && (p[k] === undefined || n3(p[k]) !== n3(q[k]))).map(k => `${k.toUpperCase()}${sg(q[k])}`);
        if (w.length) L.push(`L ${w.join(' ')} R0${F}`);
      }
      p = { ...q, f: m.f || p.f };
    }
    L.push(`L Z${sg(setup.safeZ)} R0 FMAX M5`); if (setup.coolant) L.push('M9');
  }
  L.push('L M30', `END PGM ${id} MM`);
  return { name: `${id}.H`, text: L.map((s, i) => `${i} ${s}`).join('\r\n') + '\r\n' };
}
