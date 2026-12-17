import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------- viewer
const viewport = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d22);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(3, 5, 4);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x303040, 0.6));

const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 10000);
camera.position.set(8, 6, 10);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const fractalGroup = new THREE.Group();
scene.add(fractalGroup);

new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = viewport;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}).observe(viewport);

renderer.setAnimationLoop(() => {
  controls.autoRotate = ui.autorotate.checked;
  controls.update();
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------- UI
const $ = (id) => document.getElementById(id);
const ui = Object.fromEntries(
  ['depth', 'twist', 'scaleMul', 'offset', 'mirror', 'alternate', 'minScale', 'maxInst',
   'portMode', 'gradient', 'c0', 'c1', 'autorotate', 'file', 'drop', 'modelInfo', 'ports',
   'stats', 'fit', 'export'].map((id) => [id, $(id)]));

/**
 * Replace the <output> next to a range slider with an editable number field,
 * kept in sync both ways. Typed values outside the slider range widen it.
 */
function linkRange(range, onChange) {
  const out = range.parentElement.querySelector('output');
  if (!out) return;
  const num = document.createElement('input');
  num.type = 'number';
  num.className = 'num';
  num.step = range.step || 1;
  num.value = range.value;
  num.setAttribute('aria-label', range.parentElement.querySelector('label')?.textContent ?? '');
  out.replaceWith(num);
  range.addEventListener('input', () => { num.value = range.value; });
  num.addEventListener('input', () => {
    if (num.value === '' || !Number.isFinite(+num.value)) return; // mid-typing, e.g. "-"
    const v = +num.value;
    if (v < +range.min) range.min = v;
    if (v > +range.max) range.max = v;
    const step = +range.step || 1;
    if (Math.abs((v - +range.min) / step - Math.round((v - +range.min) / step)) > 1e-6) range.step = 'any';
    range.value = v;
    onChange();
  });
  num.addEventListener('change', () => { num.value = range.value; }); // normalise on blur / Enter
  num.addEventListener('keydown', (e) => { if (e.key === 'Enter') num.blur(); });
}

for (const el of document.querySelectorAll('#panel input, #panel select')) {
  if (el.type === 'file' || el.classList.contains('num')) continue;
  if (el.type === 'range') linkRange(el, rebuild);
  el.addEventListener('input', rebuild);
}

// ---------------------------------------------------------------- model analysis
let model = null; // { body: [{geo, material}], red: Port, blues: [Port], bbox }

const isColor = (c, r, g, b) =>
  Math.abs(c.r - r) < 0.35 && Math.abs(c.g - g) < 0.35 && Math.abs(c.b - b) < 0.35;

function roleOf(material) {
  const name = (material.name || '').toLowerCase();
  if (/\bred\b|^red|port_?in|attach/.test(name)) return 'red';
  if (/\bblue\b|^blue|port_?out|grow/.test(name)) return 'blue';
  const c = material.color;
  if (c && isColor(c, 1, 0, 0)) return 'red';
  if (c && isColor(c, 0, 0, 1)) return 'blue';
  return 'body';
}

/** Keep only position + normal, in world space, indexed. */
function cleanGeometry(mesh) {
  let g = mesh.geometry.clone();
  for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  g.morphAttributes = {};
  g.applyMatrix4(mesh.matrixWorld);
  if (!g.index) {
    const idx = new Uint32Array(g.attributes.position.count).map((_, i) => i);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

/** Split a geometry into groups of triangles connected through shared vertex positions. */
function connectedComponents(geo) {
  const pos = geo.attributes.position, idx = geo.index.array;
  const key = (i) => `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`;
  const canon = new Map(), vid = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = key(i);
    if (!canon.has(k)) canon.set(k, canon.size);
    vid[i] = canon.get(k);
  }
  const parent = Array.from({ length: canon.size }, (_, i) => i);
  const find = (a) => (parent[a] === a ? a : (parent[a] = find(parent[a])));
  for (let t = 0; t < idx.length; t += 3) {
    const a = find(vid[idx[t]]);
    parent[find(vid[idx[t + 1]])] = a;
    parent[find(vid[idx[t + 2]])] = a;
  }
  const groups = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(vid[idx[t]]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(idx[t], idx[t + 1], idx[t + 2]);
  }
  return [...groups.values()].map((tri) => {
    const g = geo.clone();
    g.setIndex(tri);
    return g;
  });
}

/** Area-weighted centroid / normal, total area and an in-plane tangent. */
function faceFrame(geo) {
  const pos = geo.attributes.position, idx = geo.index.array;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), centroid = new THREE.Vector3(), cr = new THREE.Vector3();
  let area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    a.fromBufferAttribute(pos, idx[t]);
    b.fromBufferAttribute(pos, idx[t + 1]);
    c.fromBufferAttribute(pos, idx[t + 2]);
    cr.subVectors(b, a).cross(c.clone().sub(a));
    const ta = cr.length() / 2;
    n.add(cr);
    area += ta;
    centroid.addScaledVector(a.add(b).add(c).divideScalar(3), ta);
  }
  centroid.divideScalar(area || 1);
  n.normalize();
  // Tangent: world X projected on the face plane (world Z if the face looks along X).
  const ref = Math.abs(n.x) > 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const tangent = ref.addScaledVector(n, -ref.dot(n)).normalize();
  return { origin: centroid, normal: n, tangent, area };
}

function analyse(gltfScene) {
  gltfScene.updateMatrixWorld(true);
  const body = new Map(), red = [], blue = [];
  gltfScene.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.length > 1) console.warn('Multi-material mesh; using first material for', o.name);
    const mat = mats[0];
    const geo = cleanGeometry(o);
    const role = roleOf(mat);
    if (role === 'red') red.push(geo);
    else if (role === 'blue') blue.push(geo);
    else {
      if (!body.has(mat)) body.set(mat, []);
      body.get(mat).push(geo);
    }
  });
  if (!red.length) throw new Error('No red (attach) face found.');
  if (!blue.length) throw new Error('No blue (growth) face found.');

  const merge = (list) => (list.length === 1 ? list[0] : mergeGeometries(list));
  const redGeo = merge(red);
  const redMat = mats0(gltfScene, 'red');
  const blueMat = mats0(gltfScene, 'blue');
  const ports = connectedComponents(merge(blue)).map((geo, i) => ({
    geo, frame: faceFrame(geo), enabled: true, twist: 0, scale: 1, index: i,
  }));
  const m = {
    body: [...body].map(([material, list]) => ({ material, geo: merge(list) })),
    red: { geo: redGeo, frame: faceFrame(redGeo), material: redMat },
    blueMaterial: blueMat,
    ports,
    bbox: new THREE.Box3().setFromObject(gltfScene),
  };
  return m;
}

function mats0(root, role) {
  let found = null;
  root.traverse((o) => {
    if (found || !o.isMesh) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (roleOf(mat) === role) found = mat;
  });
  return found;
}

// ---------------------------------------------------------------- port transforms
const basis = (x, y) => new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y));

/**
 * Transform that places a copy of the model so its red face lies on `port`,
 * facing into the parent: T(o_b) · R_b · S(s) · T(0,-gap,0) · R_rᵀ · T(-o_r)
 */
function portTransform(port, twistDeg, mirror) {
  const r = model.red.frame, b = port.frame;
  const s = Math.sqrt(b.area / r.area) * +ui.scaleMul.value * port.scale;
  const inward = b.normal.clone().negate();
  const t = b.tangent.clone().applyAxisAngle(b.normal, THREE.MathUtils.degToRad(twistDeg));
  const Rb = basis(t, inward);
  if (mirror) Rb.multiply(new THREE.Matrix4().makeScale(-1, 1, 1));
  const RrT = basis(r.tangent, r.normal).transpose();
  const M = new THREE.Matrix4().makeTranslation(b.origin.x, b.origin.y, b.origin.z)
    .multiply(Rb)
    .multiply(new THREE.Matrix4().makeScale(s, s, s))
    .multiply(new THREE.Matrix4().makeTranslation(0, -+ui.offset.value, 0))
    .multiply(RrT)
    .multiply(new THREE.Matrix4().makeTranslation(-r.origin.x, -r.origin.y, -r.origin.z));
  return { M, s };
}

// ---------------------------------------------------------------- growth
function grow() {
  const depth = +ui.depth.value, minScale = +ui.minScale.value;
  const maxInst = Math.max(1, +ui.maxInst.value || 1);
  const twist = +ui.twist.value, mirror = ui.mirror.checked, alt = ui.alternate.checked;
  // Precompute per-port transforms for even / odd levels (alternating twist).
  const T = model.ports.map((p) => [0, 1].map((parity) => {
    const sign = alt && parity ? -1 : 1;
    return portTransform(p, sign * (twist + p.twist), mirror);
  }));
  const items = [{ m: new THREE.Matrix4(), d: 0, s: 1, hasChild: [] }];
  let capped = false;
  outer: for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.d >= depth) continue;
    for (let k = 0; k < model.ports.length; k++) {
      if (!model.ports[k].enabled) continue;
      const { M, s } = T[k][it.d % 2];
      const cs = it.s * s;
      if (cs < minScale) continue;
      if (items.length >= maxInst) { capped = true; break outer; }
      items.push({ m: it.m.clone().multiply(M), d: it.d + 1, s: cs, hasChild: [] });
      it.hasChild[k] = true;
    }
  }
  return { items, capped };
}

// ---------------------------------------------------------------- build scene
function flipWinding(geo) {
  const g = geo.clone();
  const idx = g.index.array.slice();
  for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

const flipCache = new WeakMap();
const flipped = (geo) => {
  if (!flipCache.has(geo)) flipCache.set(geo, flipWinding(geo));
  return flipCache.get(geo);
};

function makeMaterial(src, opts = {}) {
  const m = new THREE.MeshStandardMaterial({
    color: src?.color?.clone() ?? new THREE.Color(0xcccccc),
    roughness: src?.roughness ?? 0.5,
    metalness: src?.metalness ?? 0,
    side: THREE.DoubleSide,
    ...opts,
  });
  m.name = src?.name ?? 'material';
  return m;
}

/** Add instanced meshes for `geo` at the given items (split by handedness). */
function addInstances(geo, material, list, colorOf, name) {
  if (!list.length) return;
  const pos = [], neg = [];
  for (const it of list) (it.m.determinant() < 0 ? neg : pos).push(it);
  for (const [subset, g] of [[pos, geo], [neg, flipped(geo)]]) {
    if (!subset.length) continue;
    const im = new THREE.InstancedMesh(g, material, subset.length);
    im.name = name;
    const col = new THREE.Color();
    subset.forEach((it, i) => {
      im.setMatrixAt(i, it.m);
      im.setColorAt(i, colorOf ? colorOf(it, col) : col.set(0xffffff));
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    fractalGroup.add(im);
  }
}

let lastGrowth = null;

function rebuild() {
  if (!model) return;
  for (const c of [...fractalGroup.children]) {
    fractalGroup.remove(c);
    c.dispose?.();
    c.material.dispose();
  }
  const { items, capped } = grow();
  lastGrowth = items;
  const maxD = items.reduce((a, it) => Math.max(a, it.d), 0) || 1;
  const c0 = new THREE.Color(ui.c0.value), c1 = new THREE.Color(ui.c1.value);
  const gradient = ui.gradient.checked;
  const mode = ui.portMode.value;

  const bodySrc = model.body[0]?.material;
  const bodyColor = (it, col) => (gradient ? col.lerpColors(c0, c1, it.d / maxD) : col.copy(bodySrc?.color ?? c0));
  const bodyMat = (src) => makeMaterial(src, gradient ? { color: 0xffffff } : {});

  for (const part of model.body) {
    const mat = bodyMat(part.material);
    addInstances(part.geo, mat, items,
      gradient ? bodyColor : () => new THREE.Color(0xffffff), `body_${part.material.name}`);
  }

  if (mode !== 'hide') {
    const redMat = makeMaterial(model.red.material, { polygonOffset: true, polygonOffsetFactor: -1, toneMapped: false });
    const blueMat = makeMaterial(model.blueMaterial, { polygonOffset: true, polygonOffsetFactor: -1, toneMapped: false });
    const asBody = makeMaterial(bodySrc, { color: 0xffffff });
    const colored = mode === 'color';
    const tipsColored = mode === 'last';

    // Red attach face: coloured only on the root (others sit inside the joint).
    if (colored) addInstances(model.red.geo, redMat, items, null, 'port_red');
    else {
      if (tipsColored) addInstances(model.red.geo, redMat, items.filter((it) => it.d === 0), null, 'port_red');
      else addInstances(model.red.geo, asBody, items.filter((it) => it.d === 0), bodyColor, 'port_red');
      addInstances(model.red.geo, asBody, items.filter((it) => it.d > 0), bodyColor, 'port_red_joint');
    }
    // Blue growth faces: hidden where a child covers them, otherwise coloured / body.
    model.ports.forEach((p, k) => {
      const list = colored ? items : items.filter((it) => !it.hasChild[k]);
      if (colored || tipsColored) addInstances(p.geo, blueMat, list, null, `port_blue_${k}`);
      else addInstances(p.geo, asBody, list, bodyColor, `port_blue_${k}`);
    });
  }

  const tris = fractalGroup.children.reduce((a, m) => a + (m.geometry.index.count / 3) * m.count, 0);
  ui.stats.classList.toggle('error', capped);
  ui.stats.textContent =
    `${items.length.toLocaleString()} copies · depth ${items.reduce((a, it) => Math.max(a, it.d), 0)}` +
    ` · ${Math.round(tris).toLocaleString()} triangles` +
    (capped ? '\nStopped at max copies.' : '');
}

function frame() {
  if (!lastGrowth) return;
  const box = new THREE.Box3(), b = model.bbox, p = new THREE.Vector3();
  for (const it of lastGrowth)
    for (let i = 0; i < 8; i++)
      box.expandByPoint(p.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(it.m));
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1;
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(sphere.center);
  camera.position.copy(sphere.center).addScaledVector(dir, dist);
  camera.near = dist / 1000;
  camera.far = dist * 100;
  camera.updateProjectionMatrix();
}
ui.fit.addEventListener('click', frame);

// ---------------------------------------------------------------- per-port controls
function buildPortUI() {
  ui.ports.innerHTML = '';
  model.ports.forEach((p, k) => {
    const div = document.createElement('div');
    div.className = 'port';
    const s0 = Math.sqrt(p.frame.area / model.red.frame.area);
    div.innerHTML = `
      <h3>Blue port ${k + 1} <span class="info">(scale ${s0.toFixed(3)})</span></h3>
      <div class="row check"><label><input type="checkbox" data-k="enabled" checked /> Grow here</label></div>
      <div class="row"><label>Extra twist (°)</label><input type="range" data-k="twist" min="-180" max="180" value="0" /><output>0</output></div>
      <div class="row"><label>Extra scale</label><input type="range" data-k="scale" min="0.5" max="1.5" step="0.005" value="1" /><output>1</output></div>`;
    for (const el of div.querySelectorAll('input')) {
      const update = () => {
        p[el.dataset.k] = el.type === 'checkbox' ? el.checked : +el.value;
        rebuild();
      };
      if (el.type === 'range') linkRange(el, update);
      el.addEventListener('input', update);
    }
    ui.ports.appendChild(div);
  });
}

// ---------------------------------------------------------------- loading
const loader = new GLTFLoader();
let modelName = 'fractal';

async function loadModel(source, name) {
  ui.modelInfo.classList.remove('error');
  ui.modelInfo.textContent = `Loading ${name}…`;
  try {
    const gltf = typeof source === 'string'
      ? await loader.loadAsync(source)
      : await loader.parseAsync(source, '');
    model = analyse(gltf.scene);
    modelName = name.replace(/\.(glb|gltf)$/i, '');
    const r = model.red.frame;
    ui.modelInfo.textContent =
      `${name}\nRed face: area ${r.area.toFixed(3)}, normal (${r.normal.toArray().map((v) => v.toFixed(2)).join(', ')})` +
      `\n${model.ports.length} blue port${model.ports.length > 1 ? 's' : ''}`;
    buildPortUI();
    rebuild();
    frame();
  } catch (e) {
    console.error(e);
    ui.modelInfo.classList.add('error');
    ui.modelInfo.textContent = `Could not use ${name}: ${e.message}`;
  }
}

const readFile = (file) => file.arrayBuffer().then((buf) => loadModel(buf, file.name));
ui.file.addEventListener('change', () => ui.file.files[0] && readFile(ui.file.files[0]));
for (const t of [ui.drop, viewport]) {
  t.addEventListener('dragover', (e) => { e.preventDefault(); ui.drop.classList.add('over'); });
  t.addEventListener('dragleave', () => ui.drop.classList.remove('over'));
  t.addEventListener('drop', (e) => {
    e.preventDefault();
    ui.drop.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) readFile(f);
  });
}

// ---------------------------------------------------------------- export (instances baked into plain meshes)
function bake(im) {
  const g = im.geometry, pos = g.attributes.position, nor = g.attributes.normal, idx = g.index.array;
  const vc = pos.count, n = im.count;
  const P = new Float32Array(vc * 3 * n), N = new Float32Array(vc * 3 * n), C = new Float32Array(vc * 3 * n);
  const I = new Uint32Array(idx.length * n);
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3(), col = new THREE.Color();
  for (let i = 0; i < n; i++) {
    im.getMatrixAt(i, m);
    nm.getNormalMatrix(m);
    if (im.instanceColor) im.getColorAt(i, col); else col.set(0xffffff);
    for (let j = 0; j < vc; j++) {
      const o = (i * vc + j) * 3;
      v.fromBufferAttribute(pos, j).applyMatrix4(m).toArray(P, o);
      v.fromBufferAttribute(nor, j).applyMatrix3(nm).normalize().toArray(N, o);
      C[o] = col.r; C[o + 1] = col.g; C[o + 2] = col.b;
    }
    for (let j = 0; j < idx.length; j++) I[i * idx.length + j] = idx[j] + i * vc;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  out.setAttribute('color', new THREE.BufferAttribute(C, 3));
  out.setIndex(new THREE.BufferAttribute(I, 1));
  const mat = im.material.clone();
  mat.vertexColors = true;
  mat.polygonOffset = false;
  return new THREE.Mesh(out, mat);
}

ui.export.addEventListener('click', async () => {
  const root = new THREE.Group();
  root.name = `${modelName}_fractal`;
  for (const im of fractalGroup.children) {
    const mesh = bake(im);
    mesh.name = im.name;
    root.add(mesh);
  }
  const glb = await new GLTFExporter().parseAsync(root, { binary: true });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }));
  a.download = `${modelName}_fractal_d${ui.depth.value}.glb`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

loadModel('models/frac_01_01.glb', 'frac_01_01.glb');
window.__fractal = { renderer, scene, camera, controls, fractalGroup };
