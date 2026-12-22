export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
/** 数字输入行；不合法的输入会恢复原值。 */
export function numberRow(obj, [key, label, min, max, unit, dec = 2], onchange) {
  const i = el('input', { type: 'number', id: `x-${key}`, min, max, step: 'any', value: obj[key] });
  i.onchange = () => { const v = i.valueAsNumber; if (Number.isFinite(v)) { obj[key] = +Math.min(max, Math.max(min, v)).toFixed(dec); onchange(); } i.value = obj[key]; };
  return el('div', { className: 'row' }, el('label', { textContent: label, htmlFor: i.id }), i, el('span', { textContent: unit }));
}
export const pickRow = (label, id, options, value, onchange) => {
  const s = el('select', { id }); for (const [k, n] of options) s.append(new Option(n, k)); s.value = value; s.onchange = () => onchange(s.value);
  return el('div', { className: 'row pick' }, el('label', { textContent: label, htmlFor: id }), s);
};
export const group = (name, ...kids) => el('fieldset', {}, el('legend', { textContent: name }), ...kids);
export const store = (key, init) => { let v = init; try { const s = JSON.parse(localStorage.getItem(key)) || {}; for (const k in init) if (typeof s[k] === typeof init[k] && (typeof init[k] !== 'number' || Number.isFinite(s[k]))) v[k] = s[k]; } catch { /* 忽略 */ } return [v, () => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 忽略 */ } }]; };
export function save(blob, name) { const a = el('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }

let url;
/** 后台线程（代码内嵌在页面里，双击打开也能用）。 */
export function startWorker(onmessage) {
  url ??= URL.createObjectURL(new Blob([document.getElementById('worker-code').textContent], { type: 'text/javascript' }));
  const w = new Worker(url); w.onmessage = e => onmessage(e.data); w.onerror = e => onmessage({ type: 'error', message: e.message || '后台计算出错' });
  return w;
}
