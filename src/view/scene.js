// 三维预览。孔不做布尔运算：片元着色器按解析公式剔除孔内的点，再补上孔壁，
// 所以拖动滑块时可以实时更新。轴线沿 X；半径在 YZ 平面。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { sample } from '../core/contour.js';
import { windowContour } from '../core/web.js';
import { stressColor } from './colors.js';

const MAX_ROWS = 8, CUT = Math.PI / 2;

const VERT = 'varying vec3 vObj;\nvoid main() {\nvObj = position;';
const HEAD = `
varying vec3 vObj;
uniform float uCut, uHoleA, uHoleN, uRi, uRb, uWebA, uWebN, uWebR;
uniform vec4 uPost; uniform bool uPosts;
uniform vec2 uWebZ; uniform int uRows; uniform vec2 uRow[${MAX_ROWS}]; uniform int uPart;
float nearest(float ang, float n, float phase) { float s = 6.283185307 / n; return floor((ang - phase) / s + 0.5) * s + phase; }
// 与 core/web.js 的 inWindow 相同。uPost = (柱宽, 圆角, 内半径, 外半径)
bool inWindow(float r, float ang) {
  if (r <= uPost.z || r >= uPost.w) return false;
  float d = ang - nearest(ang, uWebN, 0.0), x = r * cos(d), y = abs(r * sin(d));
  if (x <= 0.0) return false;
  float h = uPost.x * 0.5 + uPost.y, A = uPost.z + uPost.y, B = uPost.w - uPost.y, q = clamp(r, A, B) / r, dist = 1e6;
  if (y * q >= h) dist = abs(r - r * q);
  float m = length(vec2(x, h));
  if (y < h && m >= A && m <= B) dist = min(dist, h - y);
  dist = min(dist, distance(vec2(x, y), vec2(sqrt(A * A - h * h), h)));
  dist = min(dist, distance(vec2(x, y), vec2(sqrt(B * B - h * h), h)));
  return dist < uPost.y;
}
`;
// uPart：0 杯体，1 孔壁（裁到内外壁之间），2 其他（只受剖切影响），3 轴（不剖）
const BODY = `
void main() {
  float rr = length(vObj.yz), ang = atan(vObj.z, vObj.y);
  if (uPart != 3 && uCut > 0.0 && ang > 0.0005 && ang < uCut - 0.0005) discard;
  if (uPart == 1 && (rr < uRi || rr > uRb)) discard;
  if (uPart == 0) {
    if (uHoleN > 0.5 && rr > uRi - 0.02 && rr < uRb + 0.02)
      for (int i = 0; i < uRows; i++) {
        float a = nearest(ang, uHoleN, uRow[i].y);
        float t = rr * sin(ang - a), z = vObj.x - uRow[i].x;
        if (cos(ang - a) > 0.0 && t * t + z * z < uHoleA * uHoleA) discard;
      }
    if (uWebN > 0.5 && vObj.x > uWebZ.x - 0.01 && vObj.x < uWebZ.y + 0.01) {
      if (uPosts) { if (inWindow(rr, ang)) discard; }
      else { float a = nearest(ang, uWebN, 0.0); if (distance(vObj.yz, uWebR * vec2(cos(a), sin(a))) < uWebA) discard; }
    }
  }
`;

/** 应力云图要在直线段中间也有顶点。 */
function refine(pts, step) {
  return pts.flatMap((q, i) => {
    if (!i) return [q];
    const o = pts[i - 1], m = Math.max(1, Math.ceil(Math.hypot(q.p[0] - o.p[0], q.p[1] - o.p[1]) / step));
    return Array.from({ length: m }, (_, k) => { const t = (k + 1) / m, mix = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; return { p: mix(o.p, q.p), n: mix(o.n, q.n) }; });
  });
}
function revolveGeometry(segments, step = 0, TURNS = 180) {
  const pos = [], nor = [], idx = [];
  for (let pts of sample(segments, 0.1)) {
    if (step) pts = refine(pts, step);
    if (pts.every(q => Math.hypot(q.p[0] - pts[0].p[0], q.p[1] - pts[0].p[1]) < 1e-7)) continue;
    const base = pos.length / 3;
    for (const { p, n } of pts) for (let j = 0; j <= TURNS; j++) {
      const f = j / TURNS * 2 * Math.PI, c = Math.cos(f), s = Math.sin(f);
      pos.push(p[0], p[1] * c, p[1] * s);
      nor.push(n[0], n[1] * c, n[1] * s);
    }
    for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < TURNS; j++) {
      const a = base + i * (TURNS + 1) + j, b = a + 1, c = a + TURNS + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  return geometry(pos, nor, idx);
}

function geometry(pos, nor, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

/** 剖切面：截面本身，放在角度 0 和 CUT 两处。 */
function capGeometry(segments) {
  const pts = sample(segments, 0.1).flat().map(q => new THREE.Vector2(q.p[0], q.p[1]))
    .filter((p, i, a) => !i || p.distanceTo(a[i - 1]) > 1e-6);
  if (pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
  const flat = new THREE.ShapeGeometry(new THREE.Shape(pts));
  const P = flat.attributes.position, I = flat.index, pos = [], nor = [], idx = [];
  for (const [angle, sign] of [[0, 1], [CUT, -1]]) {
    const base = pos.length / 3, c = Math.cos(angle), s = Math.sin(angle);
    for (let i = 0; i < P.count; i++) { pos.push(P.getX(i), P.getY(i) * c, P.getY(i) * s); nor.push(0, -s * sign, c * sign); }
    for (let i = 0; i < I.count; i += 3) {
      const t = [I.getX(i), I.getX(i + 1), I.getX(i + 2)].map(k => k + base);
      idx.push(...(sign > 0 ? t : t.reverse()));
    }
  }
  flat.dispose();
  return geometry(pos, nor, idx);
}

/** 剖切面的应力网格：直接用有限元的截面网格。 */
function meshCap({ P, tris }) {
  const pos = [], nor = [], idx = [];
  for (const [angle, sign] of [[0, 1], [CUT, -1]]) {
    const base = pos.length / 3, c = Math.cos(angle), s = Math.sin(angle);
    for (const [z, r] of P) { pos.push(z, r * c, r * s); nor.push(0, -s * sign, c * sign); }
    for (const [a, b, d, e, f, h] of tris) idx.push(...[a, e, h, e, b, f, h, f, d, e, f, h].map(i => i + base));
  }
  return geometry(pos, nor, idx);
}

function holeWalls(g, M = 1) {
  const pos = [], nor = [], idx = [], K = 28;
  const tube = (point, normal) => {
    const base = pos.length / 3;
    for (let k = 0; k <= K; k++) {
      const t = k / K * 2 * Math.PI, n = normal(t);
      for (let e = 0; e <= M; e++) { pos.push(...point(t, e / M)); nor.push(...n); }
    }
    for (let k = 0; k < K; k++) for (let e = 0; e < M; e++) { const a = base + (M + 1) * k + e, b = a + M + 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  };
  const { a, n, rows } = g.holes;
  for (const row of rows) for (let i = 0; i < n; i++) {
    const f = i / n * 2 * Math.PI + row.phase, c = Math.cos(f), s = Math.sin(f);
    const lo = Math.sqrt(g.Ri ** 2 - a * a) - 0.01;
    tube((t, e) => { const x = lo + (g.Rb - lo) * e, y = a * Math.sin(t); return [row.z + a * Math.cos(t), x * c - y * s, x * s + y * c]; },
      t => [-Math.cos(t), Math.sin(t) * s, -Math.sin(t) * c]);
  }
  const barrel = geometry(pos.splice(0), nor.splice(0), idx.splice(0));
  const w = g.web;
  if (w.style === 'posts' && w.n) {
    const wall = sample(windowContour(w), 0.15).map(q => refine(q, 0.4));
    for (let i = 0; i < w.n; i++) {
      const c = Math.cos(2 * Math.PI * i / w.n), s = Math.sin(2 * Math.PI * i / w.n), rot = ([x, y]) => [x * c - y * s, x * s + y * c];
      for (const pts of wall) {
        const base = pos.length / 3;
        for (const { p, n } of pts) for (let e = 0; e <= M; e++) { pos.push(g.w0 + (g.w1 - g.w0) * e / M, ...rot(p)); nor.push(0, ...rot(n)); }
        for (let k = 0; k < pts.length - 1; k++) for (let e = 0; e < M; e++) { const a = base + (M + 1) * k + e, b = a + M + 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
      }
    }
  } else for (let i = 0; i < w.n; i++) {
    const f = i / w.n * 2 * Math.PI, cy = w.r * Math.cos(f), cz = w.r * Math.sin(f);
    tube((t, e) => [g.w0 + (g.w1 - g.w0) * e, cy + w.a * Math.cos(t), cz + w.a * Math.sin(t)], t => [0, -Math.cos(t), -Math.sin(t)]);
  }
  return [barrel, geometry(pos, nor, idx)];
}

export function createScene(host) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.append(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 1, 1000);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.03).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-30, 60, 50);
  scene.add(key);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false; controls.minDistance = 45; controls.maxDistance = 260;

  const u = {
    uCut: { value: 0 }, uHoleA: { value: 0 }, uHoleN: { value: 0 }, uRi: { value: 0 }, uRb: { value: 0 },
    uPost: { value: new THREE.Vector4() }, uPosts: { value: false },
    uWebA: { value: 0 }, uWebN: { value: 0 }, uWebR: { value: 0 }, uWebZ: { value: new THREE.Vector2() },
    uRows: { value: 0 }, uRow: { value: Array.from({ length: MAX_ROWS }, () => new THREE.Vector2()) },
  };
  const material = (part, options) => {
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...options });
    m.onBeforeCompile = s => {
      Object.assign(s.uniforms, u, { uPart: { value: part } });
      s.vertexShader = s.vertexShader.replace('void main() {', VERT);
      s.fragmentShader = s.fragmentShader.replace('void main() {', HEAD + BODY);
    };
    m.customProgramCacheKey = () => 'openspool';
    return m;
  };
  const metal = { metalness: 0.9, roughness: 0.32 };
  const mBody = material(0, metal), mWall = material(1, metal), mWebWall = material(2, metal);
  const mCap = material(0, { metalness: 0.35, roughness: 0.6, color: 0x9aa3a2 });
  const back = { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 };
  const mLine = material(2, { roughness: 0.75, color: 0xe0ae3f, ...back });
  const mLineCap = material(2, { roughness: 0.9, color: 0xc7922a, ...back });
  const mShaft = material(3, { metalness: 1, roughness: 0.22, color: 0xd5d9da });

  // 线的横纹
  const cv = document.createElement('canvas'); cv.width = 8; cv.height = 8;
  const cx = cv.getContext('2d'), grad = cx.createLinearGradient(0, 0, 8, 0);
  grad.addColorStop(0, '#777'); grad.addColorStop(0.5, '#fff'); grad.addColorStop(1, '#777');
  cx.fillStyle = grad; cx.fillRect(0, 0, 8, 8);
  const strands = new THREE.CanvasTexture(cv);
  strands.wrapS = strands.wrapT = THREE.RepeatWrapping; strands.colorSpace = THREE.SRGBColorSpace;
  mLine.map = strands;

  const meshes = Object.fromEntries([['body', mBody], ['wall', mWall], ['webWall', mWebWall], ['cap', mCap],
    ['line', mLine], ['lineCap', mLineCap], ['shaft', mShaft]].map(([k, m]) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
    mesh.frustumCulled = false; scene.add(mesh); return [k, mesh];
  }));
  // 应力云图：换成带顶点颜色的哑光材质
  const PARTS = ['body', 'wall', 'webWall', 'cap'], plain = Object.fromEntries(PARTS.map(k => [k, meshes[k].material]));
  const heat = Object.fromEntries(PARTS.map(k => [k, material(k === 'wall' ? 1 : k === 'webWall' ? 2 : 0, { vertexColors: true, metalness: 0, roughness: 0.85, envMapIntensity: 0.9, toneMapped: false })]));
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 12), new THREE.MeshBasicMaterial({ color: 0x111111, toneMapped: false }));
  marker.visible = false; scene.add(marker);
  let stressOn = false, current = null;
  const set = (k, g) => { meshes[k].geometry.dispose(); meshes[k].geometry = g; };

  let queued = false;
  const draw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; renderer.render(scene, camera); }); } };
  const home = () => { camera.position.set(-62, 40, 88); controls.target.set(0, 0, 0); controls.update(); draw(); };
  controls.addEventListener('change', draw);
  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h;
    camera.fov = w > h ? 28 : 2 * Math.atan(Math.tan(14 * Math.PI / 180) * h / w) * 180 / Math.PI;
    camera.updateProjectionMatrix(); draw();
  };
  new ResizeObserver(resize).observe(host);
  home();

  let full = true, cut = false;
  const visibility = () => {
    u.uCut.value = cut ? CUT : 0;
    meshes.cap.visible = cut; meshes.line.visible = full && !stressOn; meshes.lineCap.visible = full && cut && !stressOn; marker.visible = stressOn; draw();
  };
  return {
    home,
    setView(s) { ({ full, cut } = s); visibility(); },
    setColor(hex) { for (const m of [mBody, mWall, mWebWall]) m.color.set(hex); draw(); },
    /** 生成云图用的细网格，返回各部分的顶点坐标，交给求解线程查应力。 */
    stressPoints(sim) {
      const g = current.geom, [wall, webWall] = holeWalls(g, 4), fine = { body: revolveGeometry(g.segments, 0.4, 360), wall, webWall, cap: meshCap(sim) };
      this.fine = fine;
      return Object.fromEntries(PARTS.map(k => [k, fine[k].attributes.position.array.slice()]));
    },
    showStress(values, max, peak) {
      for (const k of PARTS) {
        const v = values[k], c = new Float32Array(3 * v.length);
        for (let i = 0; i < v.length; i++) c.set(stressColor(v[i] / max), 3 * i);
        this.fine[k].setAttribute('color', new THREE.BufferAttribute(c, 3));
        if (meshes[k].geometry !== this.fine[k]) set(k, this.fine[k]);
        meshes[k].material = heat[k];
      }
      marker.position.set(peak.z, peak.r * Math.cos(peak.phi), peak.r * Math.sin(peak.phi));
      stressOn = true; visibility();
    },
    hideStress() { if (stressOn) this.update(current); },
    update(r) {
      current = r; stressOn = false; for (const k of PARTS) meshes[k].material = plain[k];
      const g = r.geom, p = r.params;
      u.uHoleA.value = g.holes.a; u.uHoleN.value = g.holes.rows.length ? g.holes.n : 0;
      u.uRi.value = g.Ri; u.uRb.value = g.Rb; u.uRows.value = g.holes.rows.length;
      g.holes.rows.forEach((w, i) => u.uRow.value[i].set(w.z, w.phase));
      u.uPosts.value = g.web.style === 'posts'; if (g.web.style === 'posts') u.uPost.value.set(g.web.w || 0, g.web.rc || 0, g.web.ra || 0, g.web.rb || 0);
      u.uWebA.value = g.web.a || 0; u.uWebN.value = g.web.n; u.uWebR.value = g.web.r || 0; u.uWebZ.value.set(g.w0, g.w1);
      set('body', revolveGeometry(g.segments)); set('cap', capGeometry(g.segments));
      const [wall, webWall] = holeWalls(g); set('wall', wall); set('webWall', webWall);
      const line = revolveGeometry(g.region), P = line.attributes.position, uv = [];
      for (let i = 0; i < P.count; i++) uv.push(P.getX(i) / Math.max(p.lineD, 0.3), 0);
      line.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      set('line', line); set('lineCap', capGeometry(g.region));
      const L = p.shaftL / 2, S = g.Rs - 0.01;
      const edge = [[-L, 0], [-L, S - 0.3], [-L + 0.3, S], [L - 0.3, S], [L, S - 0.3], [L, 0]];
      set('shaft', revolveGeometry(edge.slice(1).map((b, i) => ({ type: 'line', a: edge[i], b }))));
      visibility();
    },
  };
}
