// 最小的 ZIP 打包（不压缩，文件名用 UTF-8）。
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = d => { let c = -1; for (const b of d) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
export function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = []; let at = 0;
  const rec = (sig, f) => { const b = new DataView(new ArrayBuffer(f.reduce((s, x) => s + x[0], 4))); let o = 4; b.setUint32(0, sig, true); for (const [n, v] of f) { if (n === 2) b.setUint16(o, v, true); else b.setUint32(o, v, true); o += n; } return new Uint8Array(b.buffer); };
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), common = [[2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc(d)], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
    const h = rec(0x04034b50, [[2, 20], ...common]);
    dir.push(rec(0x02014b50, [[2, 20], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), n);
    parts.push(h, n, d); at += h.length + n.length + d.length;
  }
  const size = dir.reduce((s, x) => s + x.length, 0);
  return new Blob([...parts, ...dir, rec(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])], { type: 'application/zip' });
}
