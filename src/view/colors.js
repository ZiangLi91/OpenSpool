// 应力色标：蓝 → 青 → 黄 → 橘。
const STOPS = [[0, [28, 78, 200]], [0.3, [38, 160, 205]], [0.55, [240, 214, 92]], [1, [240, 96, 0]]];
const lin = v => (v / 255) ** 2.2;
const LIN = STOPS.map(([t, c]) => [t, c.map(lin)]);
export function stressColor(t) {
  t = Math.min(1, Math.max(0, t || 0));
  for (let i = 1; i < LIN.length; i++) if (t <= LIN[i][0]) { const [a, p] = LIN[i - 1], [b, q] = LIN[i], k = (t - a) / (b - a); return p.map((v, j) => v + (q[j] - v) * k); }
  return LIN[LIN.length - 1][1];
}
export const gradient = `linear-gradient(90deg,${STOPS.map(([t, c]) => `rgb(${c}) ${t * 100}%`).join(',')})`;
