// Three.js scenes: hero chip, FPGA board (reflex game), Vigibot mission.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createSim, camPose, project, unproject } from './vigibot-sim.js?v=20261210b';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const speed = reduceMotion ? 0 : 1;

/* ───────── shared loop & pointer ───────── */
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  pointer.tx = (e.clientX / innerWidth) * 2 - 1;
  pointer.ty = (e.clientY / innerHeight) * 2 - 1;
}, { passive: true });

const stages = new Set();
const clock = new THREE.Clock();
let looping = false;
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05) * speed;
  pointer.x += (pointer.tx - pointer.x) * 0.05;
  pointer.y += (pointer.ty - pointer.y) * 0.05;
  for (const s of stages) {
    if (!s.visible) continue;
    s.time += dt;
    s.tick(dt, s.time);
    s.renderer.render(s.scene, s.camera);
  }
}

function makeStage(canvas, { fov = 35, maxDpr = 2 } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, maxDpr));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 200);
  const stage = { renderer, scene, camera, visible: false, time: 0, tick: () => {}, onResize: null };

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    stage.onResize?.(w, h);
    camera.updateProjectionMatrix();
    if (!stage.visible) renderer.render(scene, camera);
  };
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([e]) => {
    stage.visible = e.isIntersecting;
    // hidden canvases are skipped by the compositor
    canvas.style.visibility = e.isIntersecting ? '' : 'hidden';
  }, { rootMargin: '100px' }).observe(canvas);
  stages.add(stage);
  if (!looping) { looping = true; loop(); }
  requestAnimationFrame(resize);
  return stage;
}

/* ───────── helpers ───────── */
function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

let _glow;
function glowTexture() {
  if (_glow) return _glow;
  _glow = canvasTexture(128, 128, (g) => {
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.18, 'rgba(255,255,255,.85)');
    grd.addColorStop(0.45, 'rgba(255,255,255,.18)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  });
  return _glow;
}
function glowSprite(color, scale = 1) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  }));
  s.scale.setScalar(scale);
  return s;
}
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1, ...o });
const box = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
const rbox = (w, h, d, r, m) => new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, r), m);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const rand = (a, b) => a + Math.random() * (b - a);
const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);

/* ═════════════════════════ HERO: microcontroller on a PCB (photoreal) ═════════════════════════ */
function noiseTexture(size = 256, lo = 0.35, hi = 0.65, repeat = 1) {
  const tex = canvasTexture(size, size, (g, w, h) => {
    const img = g.createImageData(w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.round((lo + Math.random() * (hi - lo)) * 255);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  return tex;
}

export function initHero(canvas) {
  const st = makeStage(canvas, { fov: 30, maxDpr: 1.5 });
  const { scene, camera, renderer } = st;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // the scene never moves (only the camera does), so shadows are rendered once
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.toneMappingExposure = 1.15;
  scene.fog = new THREE.Fog(0x06090f, 16, 36);

  const root = new THREE.Group();
  scene.add(root);

  // lighting: warm key with soft shadows, cool rim, dim fill
  scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x0a0806, 0.35));
  const key = new THREE.DirectionalLight(0xfff3e6, 2.6);
  key.position.set(5, 11, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 30 });
  key.shadow.bias = -0.0003;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9db8ff, 1.1);
  rim.position.set(-8, 5, -7);
  scene.add(rim);

  const S = 4, H = 0.4, BASE = 0.1; // chip size, thickness, stand-off
  const N = 14, PITCH = 0.26;

  // ── board: black soldermask over FR4, glossy lacquer ──
  const maskRough = noiseTexture(256, 0.45, 0.62, 18);
  const maskMat = new THREE.MeshStandardMaterial({
    color: 0x0c110f, roughness: 0.42, roughnessMap: maskRough, metalness: 0.05,
  });
  const board = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), maskMat);
  board.rotation.x = -Math.PI / 2;
  board.receiveShadow = true;
  root.add(board);

  // copper under the mask shows as slightly raised, lighter ridges
  const traceMat = new THREE.MeshStandardMaterial({ color: 0x1a221e, roughness: 0.3, metalness: 0.2 });
  const enig = mat(0xd9ad55, { metalness: 1, roughness: 0.28 }); // gold-finish pads
  const tin = mat(0xc9cdd2, { metalness: 1, roughness: 0.32 });
  const solder = mat(0xb9bec4, { metalness: 1, roughness: 0.18 });

  const traceGeos = [], padGeos = [], viaGeos = [], holeGeos = [];
  const P = (o, d, off, y = 0.004) => new THREE.Vector3(o.nx * d + o.tx * off, y, o.nz * d + o.tz * off);
  const pins = [];
  for (let side = 0; side < 4; side++) {
    const a = side * Math.PI / 2;
    const o = { nx: Math.cos(a), nz: Math.sin(a), tx: -Math.sin(a), tz: Math.cos(a), a };
    for (let i = 0; i < N; i++) {
      const off = (i - (N - 1) / 2) * PITCH;
      pins.push({ ...o, off });
      // pad under the pin foot
      const pad = P(o, S / 2 + 0.47, off, 0.006);
      padGeos.push(new THREE.BoxGeometry(0.42, 0.012, 0.15).rotateY(-a).translate(pad.x, pad.y, pad.z));
      // trace: out, 45° fan-out, then straight to a via
      const d0 = S / 2 + 0.68, run = 0.3, spread = 1.65;
      const offOut = off * spread, dd = Math.abs(offOut - off);
      const L = d0 + run + dd + 2.2 + ((i * 7 + side * 3) % 5) * 1.6;
      const pts = [P(o, S / 2 + 0.47, off), P(o, d0 + run, off), P(o, d0 + run + dd, offOut), P(o, L, offOut)];
      for (let k = 1; k < pts.length; k++) {
        const A = pts[k - 1], B = pts[k], len = A.distanceTo(B);
        if (len < 1e-4) continue;
        traceGeos.push(new THREE.BoxGeometry(len + 0.06, 0.008, 0.06)
          .rotateY(-Math.atan2(B.z - A.z, B.x - A.x)).translate((A.x + B.x) / 2, 0.004, (A.z + B.z) / 2));
      }
      const end = pts[pts.length - 1];
      viaGeos.push(new THREE.RingGeometry(0.045, 0.11, 20).rotateX(-Math.PI / 2).translate(end.x, 0.009, end.z));
      holeGeos.push(new THREE.CircleGeometry(0.045, 16).rotateX(-Math.PI / 2).translate(end.x, 0.008, end.z));
    }
  }
  const traces = new THREE.Mesh(mergeGeometries(traceGeos), traceMat);
  traces.receiveShadow = true;
  root.add(traces);
  const pads = new THREE.Mesh(mergeGeometries(padGeos), enig);
  pads.receiveShadow = true;
  root.add(pads);
  root.add(new THREE.Mesh(mergeGeometries(viaGeos), enig));
  root.add(new THREE.Mesh(mergeGeometries(holeGeos), new THREE.MeshBasicMaterial({ color: 0x020303 })));

  // silkscreen: chip outline, pin-1 mark, reference designators
  const silk = canvasTexture(2048, 2048, (g, w, h) => {
    const u = w / 16; // 16×16 board units
    const X = (x) => w / 2 + x * u, Z = (z) => h / 2 + z * u;
    g.clearRect(0, 0, w, h);
    g.strokeStyle = g.fillStyle = 'rgba(236,238,232,.92)';
    g.lineWidth = 0.035 * u;
    const c = S / 2 + 0.95;
    g.beginPath();
    g.moveTo(X(-c + 0.5), Z(-c)); g.lineTo(X(-c), Z(-c)); g.lineTo(X(-c), Z(-c + 0.5));
    [[1, -1], [1, 1], [-1, 1]].forEach(([sx, sz]) => {
      g.moveTo(X(sx * c - sx * 0.5), Z(sz * c)); g.lineTo(X(sx * c), Z(sz * c)); g.lineTo(X(sx * c), Z(sz * c - sz * 0.5));
    });
    g.stroke();
    g.beginPath(); g.arc(X(-c - 0.25), Z(-c - 0.25), 0.09 * u, 0, 7); g.fill();
    g.font = `600 ${0.36 * u}px "JetBrains Mono", monospace`;
    g.fillText('U1', X(c - 0.6), Z(-c - 0.2));
    const label = (txt, x, z, rot = 0) => { g.save(); g.translate(X(x), Z(z)); g.rotate(rot); g.fillText(txt, 0, 0); g.restore(); };
    label('Y1', 4.5, 3.2); label('C3', 3.0, 4.6); label('C4', 4.7, 2.3);
    label('U2', -5.3, -3.0); label('C1', -3.3, -4.7); label('C2', -4.8, -3.9);
    label('D1', -4.6, 3.4); label('R1', -3.2, 4.6);
    label('C5', 3.4, -4.2); label('C6', 4.6, -3.3);
    g.font = `500 ${0.3 * u}px "JetBrains Mono", monospace`;
    label('AM-CORE  REV B', -6.8, 7.2);
    label('MADE IN PARIS', 3.6, 7.2);
  });
  const silkMesh = new THREE.Mesh(new THREE.PlaneGeometry(16, 16),
    new THREE.MeshStandardMaterial({ map: silk, transparent: true, roughness: 0.8, depthWrite: false }));
  silkMesh.rotation.x = -Math.PI / 2;
  silkMesh.position.y = 0.011;
  silkMesh.receiveShadow = true;
  root.add(silkMesh);

  // ── the QFP package ──
  const chip = new THREE.Group();
  root.add(chip);
  const epoxyBump = noiseTexture(256, 0.3, 0.7, 3);
  const epoxy = new THREE.MeshStandardMaterial({
    color: 0x18191b, roughness: 0.78, metalness: 0, bumpMap: epoxyBump, bumpScale: 0.6,
  });
  const body = new THREE.Mesh(new RoundedBoxGeometry(S, H, S, 3, 0.05), epoxy);
  body.position.y = BASE + H / 2;
  body.castShadow = body.receiveShadow = true;
  chip.add(body);

  // laser-etched marking: low-contrast grey, slightly smoother than the epoxy
  const marking = canvasTexture(1024, 1024, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(160,164,170,.55)';
    g.beginPath(); g.arc(120, 120, 46, 0, 7); g.fill();          // pin-1 dimple
    g.fillStyle = 'rgba(176,180,186,.82)';
    g.textAlign = 'center';
    g.font = '600 168px "Space Grotesk", sans-serif';
    g.fillText('AM', w / 2, h * 0.43);
    g.font = '500 78px "JetBrains Mono", monospace';
    g.fillText('AM32-M1', w / 2, h * 0.58);
    g.font = '500 54px "JetBrains Mono", monospace';
    g.fillText('EMB·ROBOTICS·DRONES', w / 2, h * 0.68);
    g.fillText('2611  EFR  FRANCE', w / 2, h * 0.77);
  });
  const top = new THREE.Mesh(new THREE.PlaneGeometry(S * 0.92, S * 0.92),
    new THREE.MeshStandardMaterial({ map: marking, transparent: true, roughness: 0.55, metalness: 0, depthWrite: false }));
  top.rotation.x = -Math.PI / 2;
  top.position.y = BASE + H + 0.002;
  chip.add(top);

  // gull-wing leads (instanced) + solder fillets
  const leadGeo = mergeGeometries([
    new THREE.BoxGeometry(0.2, 0.045, 0.1).translate(0.1, BASE + 0.16, 0),
    new THREE.BoxGeometry(0.05, 0.18, 0.1).rotateZ(-0.35).translate(0.23, BASE + 0.075, 0),
    new THREE.BoxGeometry(0.24, 0.04, 0.1).translate(0.4, 0.03, 0),
  ]);
  const leads = new THREE.InstancedMesh(leadGeo, tin, pins.length);
  const fillets = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 16, 8), solder, pins.length);
  pins.forEach((p, k) => {
    q.setFromAxisAngle(up, -p.a);
    m4.compose(new THREE.Vector3(p.nx * S / 2 + p.tx * p.off, 0, p.nz * S / 2 + p.tz * p.off), q, one);
    leads.setMatrixAt(k, m4);
    m4.compose(new THREE.Vector3(p.nx * (S / 2 + 0.42) + p.tx * p.off, 0.012, p.nz * (S / 2 + 0.42) + p.tz * p.off), q, new THREE.Vector3(0.36, 0.05, 0.12));
    fillets.setMatrixAt(k, m4);
  });
  leads.castShadow = true;
  chip.add(leads, fillets);

  // ── soldered SMD parts in the free corners ──
  const parts = new THREE.Group();
  root.add(parts);
  const place = (mesh, x, z, rot = 0) => {
    mesh.position.set(x, 0, z);
    mesh.rotation.y = rot;
    mesh.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    parts.add(mesh);
    return mesh;
  };
  const chipCap = (w, d, color) => {
    const g = new THREE.Group();
    const h = d * 0.9;
    const b = new THREE.Mesh(new RoundedBoxGeometry(w * 0.62, h, d, 2, 0.02), mat(color, { roughness: 0.6 }));
    b.position.y = h / 2 + 0.012;
    g.add(b);
    for (const sx of [-1, 1]) {
      const e = new THREE.Mesh(new RoundedBoxGeometry(w * 0.2, h * 1.02, d * 1.02, 2, 0.02), tin);
      e.position.set(sx * w * 0.4, h / 2 + 0.012, 0);
      g.add(e);
      const pad = new THREE.Mesh(new THREE.BoxGeometry(w * 0.32, 0.012, d * 1.25), enig);
      pad.position.set(sx * w * 0.42, 0.006, 0);
      g.add(pad);
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 6), solder);
      f.scale.set(w * 0.22, 0.05, d * 1.05);
      f.position.set(sx * w * 0.5, 0.014, 0);
      g.add(f);
    }
    return g;
  };
  // crystal oscillator (metal can)
  const xtal = new THREE.Group();
  const can = new THREE.Mesh(new RoundedBoxGeometry(1.15, 0.36, 0.48, 3, 0.16), mat(0xd4d8dd, { metalness: 1, roughness: 0.22 }));
  can.position.y = 0.2;
  xtal.add(can);
  const xtalMark = canvasTexture(256, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.fillStyle = 'rgba(40,44,50,.75)'; g.textAlign = 'center';
    g.font = '600 46px "JetBrains Mono", monospace'; g.fillText('16.000', w / 2, h * 0.62);
  });
  const xm = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4), new THREE.MeshStandardMaterial({ map: xtalMark, transparent: true, roughness: 0.4, depthWrite: false }));
  xm.rotation.x = -Math.PI / 2; xm.position.y = 0.381;
  xtal.add(xm);
  place(xtal, 3.9, 3.9, -Math.PI / 4);
  place(chipCap(0.36, 0.18, 0xb48a5a), 3.1, 4.3, Math.PI / 2);
  place(chipCap(0.36, 0.18, 0xb48a5a), 4.3, 3.1, 0);
  // voltage regulator (SOT-223)
  const reg = new THREE.Group();
  const rb = new THREE.Mesh(new RoundedBoxGeometry(0.9, 0.22, 0.66, 2, 0.03), epoxy);
  rb.position.y = 0.14; reg.add(rb);
  const tab = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.03, 0.42), tin);
  tab.position.set(0, 0.03, -0.5); reg.add(tab);
  for (let i = -1; i <= 1; i++) {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.36), tin);
    l.position.set(i * 0.3, 0.03, 0.48); reg.add(l);
  }
  place(reg, -4.2, -4.2, Math.PI / 4);
  place(chipCap(0.5, 0.26, 0x9a7a52), -3.0, -4.5, Math.PI / 2);
  place(chipCap(0.5, 0.26, 0x9a7a52), -4.6, -3.1, 0);
  // status LED + resistor
  const led = chipCap(0.34, 0.17, 0xe8eef0);
  const ledLens = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.15),
    new THREE.MeshPhysicalMaterial({ color: 0x9dffb0, emissive: 0x39ff6a, emissiveIntensity: 0, roughness: 0.1, transmission: 0.3 }));
  ledLens.position.y = 0.19;
  led.add(ledLens);
  place(led, -3.9, 3.6, 0.6);
  const ledGlow = glowSprite(0x39ff6a, 0.9);
  ledGlow.position.set(-3.9, 0.3, 3.6);
  ledGlow.material.opacity = 0;
  root.add(ledGlow);
  place(chipCap(0.36, 0.18, 0x1a1a1a), -3.2, 4.25, 0.6);
  place(chipCap(0.36, 0.18, 0xb48a5a), 3.4, -4.1, -Math.PI / 4);
  place(chipCap(0.36, 0.18, 0xb48a5a), 4.2, -3.4, -Math.PI / 4);

  // layout: chip right on desktop, chip high on mobile
  let dist = 13, wide = true;
  st.onResize = (w, h) => {
    wide = w / h > 1.05;
    dist = wide ? 14 : 25;
    if (wide) camera.setViewOffset(w, h, -w * 0.24, 0, w, h);
    else camera.setViewOffset(w, h, 0, h * 0.34, w, h);
  };

  const clk = document.getElementById('clk');
  let clkT = 0;

  st.tick = (dt, t) => {
    const intro = 1 - Math.pow(1 - clamp01(t / 2.4), 3);
    const sp = clamp01(scrollY / innerHeight);
    const d = lerp(dist + 8, dist, intro) - sp * 3;
    const elev = lerp(0.6, 0.95, sp);
    const az = 0.65 + pointer.x * 0.2 + t * 0.03;
    camera.position.set(Math.sin(az) * Math.cos(elev) * d, Math.sin(elev) * d, Math.cos(az) * Math.cos(elev) * d);
    camera.lookAt(0, 0.2 - pointer.y * 0.3, 0);

    // heartbeat on the status LED
    const beat = (t % 1.6) < 0.08 || ((t % 1.6) > 0.2 && (t % 1.6) < 0.28) ? 1 : 0;
    ledLens.material.emissiveIntensity = beat * 2.5;
    ledGlow.material.opacity = beat * 0.9;

    if (clk && (clkT += dt) > 0.4) {
      clkT = 0;
      clk.textContent = (100 + Math.sin(t * 3.1) * 0.02).toFixed(2);
    }
  };
  return st;
}

/* ═════════════════════════ FPGA board + reflex game ═════════════════════════ */
export function initFPGA(canvas, onEvent = () => {}) {
  const st = makeStage(canvas, { fov: 30 });
  const { scene, camera } = st;

  scene.add(new THREE.HemisphereLight(0xbfdfff, 0x0a0a14, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 2);
  key.position.set(4, 10, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x3ee6ff, 1.2);
  rim.position.set(-6, 3, -5);
  scene.add(rim);

  const board = new THREE.Group();
  scene.add(board);
  const W = 7.2, D = 4.8, T = 0.12;
  const pcb = rbox(W, T, D, 0.05, mat(0x0c2f2c, { roughness: 0.55, metalness: 0.15 }));
  board.add(pcb);

  // board coords → texture pixels
  const TW = 2048, TH = Math.round(2048 * D / W);
  const px = (x) => (x / W + 0.5) * TW, pz = (z) => (z / D + 0.5) * TH;

  // layout (x: right, z: towards viewer)
  const ledX = [1.15, 1.75, 2.35, 2.95];
  const ledZ = 1.0, btnZ = 1.8;
  const swX = [-2.9, -2.4, -1.9, -1.4];
  const rgbX = [-0.6, -0.15, 0.3];
  const pmodNames = ['JA', 'JB', 'JC', 'JD'];
  const pmodXs = [-0.4, 0.75, 1.9, 3.05];

  const silk = canvasTexture(TW, TH, (g) => {
    g.clearRect(0, 0, TW, TH);
    // decorative traces
    g.strokeStyle = 'rgba(80,190,160,.22)';
    g.lineWidth = 5;
    for (let i = 0; i < 26; i++) {
      const x0 = px(-0.6 + rand(-0.6, 0.6)), z0 = pz(-0.2 + rand(-0.6, 0.6));
      const x1 = px(rand(-3.3, 3.3)), z1 = pz(rand(-2.1, 2.1));
      g.beginPath(); g.moveTo(x0, z0); g.lineTo(x0, (z0 + z1) / 2); g.lineTo(x1, (z0 + z1) / 2 + Math.abs(x1 - x0) * 0.2); g.lineTo(x1, z1); g.stroke();
    }
    g.fillStyle = '#e8f1f2';
    g.textAlign = 'center';
    g.font = '600 46px "JetBrains Mono", monospace';
    ledX.forEach((x, i) => g.fillText('LD' + (4 + i), px(x), pz(ledZ - 0.28)));
    ledX.forEach((x, i) => g.fillText('BTN' + i, px(x), pz(btnZ + 0.42)));
    swX.forEach((x, i) => g.fillText('SW' + i, px(x), pz(btnZ + 0.5)));
    rgbX.forEach((x, i) => g.fillText('LD' + i, px(x), pz(ledZ - 0.28)));
    pmodXs.forEach((x, i) => g.fillText(pmodNames[i], px(x), pz(-1.75)));
    g.font = '600 34px "JetBrains Mono", monospace';
    g.fillText('5V', px(-1.3), pz(-1.8)); g.fillText('GND', px(-1.1), pz(-1.8));
    g.font = '700 84px "Space Grotesk", sans-serif';
    g.textAlign = 'left';
    g.fillText('ARTY A7', px(-3.35), pz(-1.6));
    g.font = '500 40px "JetBrains Mono", monospace';
    g.fillStyle = 'rgba(232,241,242,.7)';
    g.fillText('REFLEX.vhd · rev B', px(-3.35), pz(-1.38));
    // board outline
    g.strokeStyle = 'rgba(232,241,242,.5)';
    g.lineWidth = 4;
    g.strokeRect(px(0.75), pz(0.65), px(3.3) - px(0.75), pz(2.25) - pz(0.65));
  });
  const silkMesh = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: silk, transparent: true, roughness: 0.6 }));
  silkMesh.rotation.x = -Math.PI / 2;
  silkMesh.position.y = T / 2 + 0.002;
  board.add(silkMesh);

  const y0 = T / 2;
  const place = (m, x, z, h) => { m.position.set(x, y0 + h / 2, z); board.add(m); return m; };
  const silver = mat(0xd5dae1, { metalness: 1, roughness: 0.25 });
  const black = mat(0x111317, { roughness: 0.5 });
  const gold = mat(0xe8b84a, { metalness: 1, roughness: 0.3 });

  // FPGA
  const fpgaLabel = canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = '#16191f'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#c9d3df'; g.textAlign = 'center';
    g.font = '700 70px "Space Grotesk", sans-serif'; g.fillText('ARTIX-7', w / 2, h * 0.45);
    g.font = '500 40px "JetBrains Mono", monospace'; g.fillStyle = '#8d9aae';
    g.fillText('XC7A35T', w / 2, h * 0.6); g.fillText('CSG324', w / 2, h * 0.72);
    g.beginPath(); g.arc(60, 60, 16, 0, 7); g.fillStyle = '#2a2f38'; g.fill();
  });
  const fpga = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.16, 1.5, 2, 0.03), [
    black, black, mat(0xffffff, { map: fpgaLabel, roughness: 0.45 }), black, black, black,
  ]);
  place(fpga, -0.6, -0.25, 0.16);
  const fpgaGlow = glowSprite(0x3ee6ff, 3.2);
  fpgaGlow.material.opacity = 0.15;
  fpgaGlow.position.set(-0.6, 0.1, -0.25);
  board.add(fpgaGlow);

  place(rbox(1.0, 0.1, 0.55, 0.02, black), 1.1, -0.65, 0.1);        // DDR3
  place(rbox(0.5, 0.08, 0.5, 0.02, black), -2.55, -0.9, 0.08);       // USB-JTAG
  place(rbox(0.4, 0.07, 0.4, 0.02, black), 2.6, -0.5, 0.07);         // flash
  place(rbox(0.55, 0.22, 0.6, 0.04, silver), -W / 2 + 0.3, -1.75, 0.22); // micro USB
  place(rbox(0.95, 0.78, 0.85, 0.04, silver), -W / 2 + 0.5, 0.45, 0.78); // RJ45
  place(rbox(0.6, 0.5, 0.5, 0.05, black), -W / 2 + 0.35, 1.7, 0.5);    // barrel jack

  // scattered passives
  const passGeo = new THREE.BoxGeometry(0.12, 0.05, 0.07);
  const passives = new THREE.InstancedMesh(passGeo, mat(0x2a2620, { roughness: 0.6 }), 60);
  for (let i = 0; i < 60; i++) {
    let x, z;
    do { x = rand(-3.3, 3.3); z = rand(-2.0, 0.55); } while (Math.abs(x + 0.6) < 1 && Math.abs(z + 0.25) < 1 || x < -2.6);
    m4.compose(new THREE.Vector3(x, y0 + 0.025, z), q.setFromAxisAngle(up, Math.random() < 0.5 ? 0 : Math.PI / 2), one);
    passives.setMatrixAt(i, m4);
  }
  board.add(passives);

  // PMOD headers (2×6)
  const pinGeo = new THREE.BoxGeometry(0.035, 0.32, 0.035);
  const hdrPins = new THREE.InstancedMesh(pinGeo, gold, 48);
  let hp = 0;
  pmodXs.forEach((x) => {
    place(box(0.95, 0.16, 0.32, black), x, -2.05, 0.16);
    for (let c = 0; c < 6; c++) for (let r = 0; r < 2; r++) {
      m4.compose(new THREE.Vector3(x - 0.375 + c * 0.15, y0 + 0.2, -2.12 + r * 0.14), q.identity(), one);
      hdrPins.setMatrixAt(hp++, m4);
    }
  });
  board.add(hdrPins);

  // buzzer circuit: PMOD JC drives a transistor that switches 5 V to the buzzer,
  // the buzzer's ground goes back to the board
  const PWR = [-1.3, -1.12]; // 5V / GND power header
  PWR.forEach((x) => {
    place(box(0.14, 0.16, 0.16, black), x, -2.1, 0.16);
    const pin = box(0.035, 0.32, 0.035, gold);
    pin.position.set(x, y0 + 0.2, -2.1);
    board.add(pin);
  });
  const bb = new THREE.Group();                       // mini breadboard
  bb.add(new THREE.Mesh(new RoundedBoxGeometry(2.3, 0.14, 0.9, 2, 0.03), mat(0xe9e6df, { roughness: 0.7 })));
  const holes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.035, 0.01, 0.035), mat(0x2a2a2a), 120);
  for (let i = 0; i < 120; i++) {
    m4.compose(new THREE.Vector3(-1.05 + (i % 30) * 0.072, 0.072, -0.3 + Math.floor(i / 30) * 0.2), q.identity(), one);
    holes.setMatrixAt(i, m4);
  }
  bb.add(holes);
  bb.position.set(1.4, -0.05, -3.35);
  board.add(bb);
  const bbTop = 0.02;
  // transistor (TO-92) + base resistor
  const trans = new THREE.Group();
  const tBody = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.24, 24, 1, false, 0, Math.PI), mat(0x101215, { roughness: 0.45 }));
  tBody.position.y = 0.32;
  trans.add(tBody);
  const tFlat = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.24), mat(0x101215, { roughness: 0.45, side: THREE.DoubleSide }));
  tFlat.position.y = 0.32; tFlat.rotation.y = Math.PI / 2;
  trans.add(tFlat);
  [-0.06, 0, 0.06].forEach((dz) => {
    const leg = box(0.015, 0.2, 0.015, mat(0xc9cdd2, { metalness: 1, roughness: 0.3 }));
    leg.position.set(0, 0.1, dz);
    trans.add(leg);
  });
  trans.position.set(1.0, bbTop, -3.35);
  board.add(trans);
  const res = new THREE.Group();
  const rb2 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 12), mat(0xc9a77a, { roughness: 0.6 }));
  rb2.rotation.z = Math.PI / 2; rb2.position.y = 0.1;
  res.add(rb2);
  res.position.set(0.62, bbTop, -3.45);
  board.add(res);
  const tGlow = glowSprite(0xffd166, 0.7);
  tGlow.position.set(1.0, 0.35, -3.35);
  tGlow.material.opacity = 0;
  board.add(tGlow);
  // buzzer
  const buzzer = new THREE.Group();
  const bz = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.3, 32), mat(0x0d0f12, { roughness: 0.4 }));
  bz.position.y = 0.15;
  buzzer.add(bz);
  const bzTop = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 16), mat(0x333840));
  bzTop.position.y = 0.31;
  buzzer.add(bzTop);
  buzzer.position.set(2.05, bbTop, -3.35);
  board.add(buzzer);
  // wires
  const wire = (pts, color) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    board.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.022, 8), mat(color, { roughness: 0.4 })));
    return curve;
  };
  const top = y0 + 0.36;
  wire([[1.525, top, -2.12], [1.3, 0.75, -2.5], [0.75, 0.45, -3.2], [0.72, 0.12, -3.45]], 0xffd23f);          // JC signal → resistor
  wire([[0.52, 0.12, -3.45], [0.5, 0.25, -3.4], [0.94, 0.2, -3.35]], 0x3b82f6);                               // resistor → base
  const vccCurve = wire([[PWR[0], top, -2.1], [-0.6, 0.9, -2.6], [0.6, 0.5, -3.1], [1.0, 0.25, -3.29]], 0xff4d5e); // 5V → transistor
  const outCurve = wire([[1.0, 0.25, -3.41], [1.4, 0.45, -3.6], [1.95, 0.25, -3.5], [2.0, 0.1, -3.42]], 0xff4d5e); // transistor → buzzer +
  wire([[2.15, 0.1, -3.2], [1.6, 0.8, -2.8], [-0.3, 1.0, -2.5], [PWR[1], top, -2.1]], 0x16181c);              // buzzer − → GND
  // current pulses on the 5 V path while the buzzer sounds
  const sparks = [0, 1, 2, 3, 4, 5].map((i) => {
    const sp = glowSprite(0xff8a5c, 0.28);
    sp.material.opacity = 0;
    board.add(sp);
    return { sp, k: i / 6 };
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.4, 48), new THREE.MeshBasicMaterial({ color: 0x3ee6ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(2.05, 0.45, -3.35);
  board.add(ring);

  // LEDs LD4–LD7 (game), with glow sprites
  const leds = ledX.map((x) => {
    const m = mat(0x1a3320, { emissive: 0x39ff6a, emissiveIntensity: 0, roughness: 0.3 });
    const led = place(box(0.16, 0.07, 0.1, m), x, ledZ, 0.07);
    const g = glowSprite(0x39ff6a, 1.1);
    g.position.set(x, 0.2, ledZ);
    g.material.opacity = 0;
    board.add(g);
    return { m, g, level: 0 };
  });
  // RGB status LEDs
  const rgbs = rgbX.map((x) => {
    const m = mat(0x222222, { emissive: 0x3ee6ff, emissiveIntensity: 0.3 });
    place(box(0.18, 0.08, 0.18, m), x, ledZ, 0.08);
    const g = glowSprite(0x3ee6ff, 0.9);
    g.position.set(x, 0.22, ledZ);
    g.material.opacity = 0.2;
    board.add(g);
    return { m, g };
  });
  const setRGB = (hex, k) => rgbs.forEach((r) => {
    r.m.emissive.setHex(hex); r.m.emissiveIntensity = 1.4 * k;
    r.g.material.color.setHex(hex); r.g.material.opacity = 0.8 * k;
  });

  // push buttons
  const buttons = ledX.map((x) => {
    place(box(0.4, 0.14, 0.4, silver), x, btnZ, 0.14);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.12, 20), black);
    cap.position.set(x, y0 + 0.2, btnZ);
    board.add(cap);
    return { cap, press: 0 };
  });
  // slide switches
  swX.forEach((x, i) => {
    place(box(0.28, 0.1, 0.42, black), x, btnZ, 0.1);
    const nub = box(0.12, 0.1, 0.14, mat(0xe8eef4));
    nub.position.set(x, y0 + 0.14, btnZ + (i % 2 ? -0.08 : 0.08));
    board.add(nub);
  });

  // mounting holes
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
    const r = new THREE.Mesh(new THREE.RingGeometry(0.08, 0.15, 20), gold);
    r.rotation.x = -Math.PI / 2;
    r.position.set(sx * (W / 2 - 0.22), y0 + 0.003, sz * (D / 2 - 0.22));
    board.add(r);
  });

  camera.position.set(0, 8, 9.6);
  camera.lookAt(0, -0.2, 0.1);
  st.onResize = (w, h) => {
    const d = (w / h < 1.15 ? 1.4 : 1.12);
    camera.position.set(0, 7.2 * d, 8.6 * d);
    camera.lookAt(0, -0.2, 0.1);
  };

  // game state machine (mirrors the VHDL FSM: IDLE → WAIT → GO → RESULT)
  let state = 'idle', timer = 1.2, target = -1, react = 0, best = Infinity, beep = 0, round = 0;
  onEvent({ state: 'IDLE' });

  st.tick = (dt, t) => {
    board.rotation.y = Math.sin(t * 0.3) * 0.22 + pointer.x * 0.2;
    board.rotation.x = pointer.y * 0.06;
    board.position.y = Math.sin(t * 0.9) * 0.05;

    timer -= dt;
    if (state === 'idle' && timer <= 0) {
      state = 'go';
      target = (Math.random() * 4) | 0;
      react = rand(0.2, 0.55);
      timer = react;
      beep = 1;
      onEvent({ state: 'GO', led: target });
    } else if (state === 'go' && timer <= 0) {
      round++;
      const hit = round % 5 !== 0; // every 5th round: wrong button
      const pressed = hit ? target : (target + 1 + ((Math.random() * 3) | 0)) % 4;
      buttons[pressed].press = 1;
      const ms = Math.round(react * 1000 + rand(-12, 12));
      if (hit) best = Math.min(best, ms);
      state = 'result';
      timer = 1.1;
      setRGB(hit ? 0x39ff6a : 0xff3355, 1);
      onEvent({ state: hit ? 'HIT' : 'MISS', ms, best: best === Infinity ? null : best });
    } else if (state === 'result' && timer <= 0) {
      state = 'idle';
      target = -1;
      timer = rand(0.7, 1.6);
      setRGB(0x3ee6ff, 0.25);
      onEvent({ state: 'WAIT' });
    }

    leds.forEach((l, i) => {
      let want = 0;
      if (state === 'go' && i === target) want = 1;
      if (state === 'result' && i === target) want = Math.sin(t * 30) > 0 ? 1 : 0.2;
      if (state === 'idle') want = 0.06 * (0.5 + 0.5 * Math.sin(t * 3 + i)); // breathing
      l.level += (want - l.level) * Math.min(1, dt * 25);
      l.m.emissiveIntensity = l.level * 3;
      l.g.material.opacity = l.level;
    });
    buttons.forEach((b) => {
      b.press = Math.max(0, b.press - dt * 5);
      b.cap.position.y = y0 + 0.2 - Math.sin(b.press * Math.PI) * 0.07;
    });
    if (state === 'idle') setRGB(0x3ee6ff, 0.2 + 0.1 * Math.sin(t * 2));
    beep = Math.max(0, beep - dt * 2.2);
    ring.material.opacity = beep * 0.8;
    ring.scale.setScalar(1 + (1 - beep) * 2.2);
    // transistor switching at the tone frequency, current flowing to the buzzer
    const on = beep > 0.05 && Math.sin(t * 60) > 0 ? 1 : 0;
    tGlow.material.opacity = on * beep;
    sparks.forEach((sp) => {
      sp.k = (sp.k + dt * 0.9) % 1;
      const pt = sp.k < 0.6 ? vccCurve.getPoint(sp.k / 0.6) : outCurve.getPoint((sp.k - 0.6) / 0.4);
      sp.sp.position.copy(pt);
      sp.sp.material.opacity = beep > 0.05 ? Math.min(1, beep * 1.5) * (sp.k < 0.6 ? 1 : on) : 0;
    });
    fpgaGlow.material.opacity = 0.12 + 0.06 * Math.sin(t * 4);
  };
  return st;
}

/* ═════════════════════════ Vigibot robot ═════════════════════════ */
// The mission is simulated by vigibot-sim.js (the team's behaviours on a kinematic PiCar-B model);
// this scene draws the course, the car and its sensors, and films the on-board camera for the cockpit.
export function initRobot(canvas, onEvent = () => {}, { feed = null } = {}) {
  const st = makeStage(canvas, { fov: 38 });
  const { scene, camera, renderer } = st;
  camera.far = 400; camera.layers.enable(1);
  const BG = 0x070b12;
  scene.fog = new THREE.Fog(BG, 26, 62);
  scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x1a1d24, 0.75));
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(-20, 40, 25);
  scene.add(key);

  const sim = createSim();
  const S = sim.st, C = sim.course;
  const W3 = (x, y, h = 0) => new THREE.Vector3(x, h, -y);

  /* floor: light lab tiles (50 cm) */
  const tiles = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#b4bac3'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '90,100,115'},${Math.random() * 0.05})`; g.fillRect(Math.random() * w, Math.random() * h, 3, 3); }
    g.strokeStyle = 'rgba(70,80,95,.35)'; g.lineWidth = 3; g.strokeRect(0, 0, w, h);
  });
  tiles.wrapS = tiles.wrapT = THREE.RepeatWrapping;
  tiles.repeat.set(200 / 5, 120 / 5);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 120), mat(0xffffff, { map: tiles, roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(60, 0, -20);
  scene.add(floor);

  /* tapes */
  const ribbon = (pts, half, color, y = 0.006) => {
    const pos = [], idx = [];
    pts.forEach((p, i) => {
      const nx = -Math.sin(p.th), ny = Math.cos(p.th);
      pos.push(p.x + nx * half, y, -(p.y + ny * half), p.x - nx * half, y, -(p.y - ny * half));
      if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat(color, { roughness: 0.55, side: THREE.DoubleSide }));
    scene.add(m); return m;
  };
  ribbon(C.lines[0].pts, 0.125, 0x111214);
  ribbon(C.lines[1].pts, 0.1, 0xe0202e);
  const rect = (r, color, y, map = null) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(r.l, r.w), mat(color, { roughness: 0.6, map }));
    m.rotation.set(-Math.PI / 2, 0, r.th); m.position.set(r.x, y, -r.y);
    scene.add(m); return m;
  };
  C.tapes.forEach((t) => rect(t, 0x1d4fd8, 0.012));
  const checker = canvasTexture(64, 512, (g, w, h) => {
    for (let i = 0; i < 2; i++) for (let j = 0; j < 16; j++) { g.fillStyle = (i + j) % 2 ? '#111' : '#f4f4f4'; g.fillRect(i * w / 2, j * h / 16, w / 2, h / 16); }
  });
  rect(C.finish, 0xffffff, 0.012, checker);

  // zone labels painted on the floor
  const label = (txt, x, y, th) => {
    const tex = canvasTexture(1024, 160, (g, w, h) => {
      g.font = '700 92px "JetBrains Mono", monospace'; g.fillStyle = 'rgba(40,50,64,.55)'; g.textBaseline = 'middle';
      g.fillText(txt, 10, h / 2);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.rotation.set(-Math.PI / 2, 0, th); m.position.set(x, 0.01, -y); scene.add(m);
  };
  const side = (p, d) => [p.x - Math.sin(p.th) * d, p.y + Math.cos(p.th) * d];
  { const p = C.lines[0].pts[20]; const [x, y] = side(p, -1.6); label('Z1 · IR LINE', x + 2.6, y, p.th); }
  { const p = C.tapes[0]; const [x, y] = side(p, -1.8); label('Z2 · OBSTACLES', x + 4, y, p.th); }
  { const p = C.tapes[1]; const [x, y] = side(p, -1.8); label('Z3 · CAMERA LINE', x + 4, y, p.th); }
  { const l = C.legs[0]; label('Z4 · LABYRINTHE', l.x0 + Math.cos(l.th) * 4.5 + Math.sin(l.th) * 2.2, l.y0 + Math.sin(l.th) * 4.5 - Math.cos(l.th) * 2.2, l.th); }

  /* crates */
  const cardboard = canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#b48650'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(80,50,20,${Math.random() * 0.08})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 6); }
    g.fillStyle = 'rgba(210,190,150,.8)'; g.fillRect(w * 0.42, 0, w * 0.16, h);
  });
  for (const c of C.crates) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(c.l, c.h, c.w), mat(0xffffff, { map: cardboard, roughness: 0.9 }));
    m.position.set(c.x, c.h / 2, -c.y); m.rotation.y = c.th; scene.add(m);
  }

  /* labyrinth walls + arrow sheets */
  const wallMat = mat(0xe9ecf0, { roughness: 0.8 });
  const WH = 2.4;
  const arrowTex = (dir) => canvasTexture(256, 180, (g, w, h) => {
    g.fillStyle = '#f7f7f5'; g.fillRect(0, 0, w, h);
    g.save(); if (dir === 'right') { g.translate(w, 0); g.scale(-1, 1); }
    g.fillStyle = '#0d0d0f';
    g.beginPath(); g.moveTo(40, 90); g.lineTo(110, 28); g.lineTo(110, 66); g.lineTo(215, 66); g.lineTo(215, 114); g.lineTo(110, 114); g.lineTo(110, 152); g.closePath(); g.fill();
    g.restore();
  });
  const arrowQuads = [];
  for (const w of C.walls) {
    const L = Math.hypot(w.bx - w.ax, w.by - w.ay), a = Math.atan2(w.by - w.ay, w.bx - w.ax);
    const m = new THREE.Mesh(new THREE.BoxGeometry(L + 0.15, WH, 0.15), wallMat);
    m.position.set((w.ax + w.bx) / 2, WH / 2, -(w.ay + w.by) / 2); m.rotation.y = a; scene.add(m);
    if (w.arrow) {
      // the sheet faces the corridor it closes
      const leg = C.legs.find((l) => l.turn === w.arrow && Math.abs(Math.cos(l.th) * (w.ax - l.x0) + Math.sin(l.th) * (w.ay - l.y0) - (l.len + 3.5)) < 0.5);
      const th = leg ? leg.th : a - Math.PI / 2;
      const cx = (w.ax + w.bx) / 2 - Math.cos(th) * 0.09, cy = (w.ay + w.by) / 2 - Math.sin(th) * 0.09;
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.0), mat(0xffffff, { map: arrowTex(w.arrow), roughness: 0.7 }));
      sheet.position.set(cx, 1.75, -cy); sheet.rotation.y = th - Math.PI / 2; scene.add(sheet);
      // outline of the arrow in world space (texture x runs along the robot's right), for the cockpit overlay
      const pts = [[40, 90], [110, 28], [110, 66], [215, 66], [215, 114], [110, 114], [110, 152]].map(([u, v]) => {
        const r = ((w.arrow === 'right' ? 256 - u : u) / 256 - 0.5) * 1.4;
        return [cx + Math.sin(th) * r, cy - Math.cos(th) * r, 1.75 + (0.5 - v / 180) * 1.0];
      });
      arrowQuads.push({ wall: w, pts });
    }
  }

  /* the car (Adeept PiCar-B): origin = rear axle centre, +x forward, -z left */
  const car = new THREE.Group(); scene.add(car);
  const acrylic = mat(0x15171b, { roughness: 0.35, metalness: 0.2 });
  const plate = rbox(2.55, 0.07, 1.15, 0.03, acrylic); plate.position.set(0.75, 0.42, 0); car.add(plate);
  const deck = rbox(1.6, 0.06, 1.05, 0.03, acrylic); deck.position.set(0.35, 0.98, 0); car.add(deck);
  const brass = mat(0xc9a14a, { metalness: 1, roughness: 0.3 });
  for (const [x, z] of [[-0.3, -0.42], [-0.3, 0.42], [1.0, -0.42], [1.0, 0.42]]) { const s = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 8), brass); s.position.set(x, 0.7, z); car.add(s); }
  const batt = rbox(1.1, 0.32, 0.5, 0.05, mat(0x22252b, { roughness: 0.6 })); batt.position.set(0.3, 0.62, 0); car.add(batt);
  for (const z of [-0.12, 0.12]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.95, 16), mat(0x2f7de0, { roughness: 0.4 })); c.rotation.z = Math.PI / 2; c.position.set(0.3, 0.75, z); car.add(c); }
  const pi = box(0.85, 0.04, 0.58, mat(0x1d6b3c, { roughness: 0.5 })); pi.position.set(0.3, 1.04, 0); car.add(pi);
  const hat = box(0.82, 0.04, 0.56, mat(0x101318, { roughness: 0.5 })); hat.position.set(0.3, 1.2, 0); car.add(hat);
  for (const [w, h, d, x, z] of [[0.2, 0.13, 0.17, -0.06, -0.18], [0.2, 0.13, 0.17, -0.06, 0.02], [0.2, 0.14, 0.2, -0.06, 0.2]]) { const b = box(w, h, d, mat(0xc0c6ce, { metalness: 0.9, roughness: 0.3 })); b.position.set(x, 1.12, z); car.add(b); }
  const motor = box(0.45, 0.28, 0.7, mat(0xf2c230, { roughness: 0.5 })); motor.position.set(-0.05, 0.33, 0); car.add(motor);
  // wheels
  const tireM = mat(0x111214, { roughness: 0.9 }), hubM = mat(0xf2c230, { roughness: 0.4 });
  const mkWheel = () => {
    const g = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.26, 28), tireM); t.rotation.x = Math.PI / 2; g.add(t);
    const h = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.27, 6), hubM); h.rotation.x = Math.PI / 2; g.add(h);
    return g;
  };
  const wheels = [], fronts = [];
  for (const [x, z, f] of [[0, -0.72, 0], [0, 0.72, 0], [1.5, -0.72, 1], [1.5, 0.72, 1]]) {
    const pivot = new THREE.Group(); pivot.position.set(x, 0.33, z); car.add(pivot);
    const w = mkWheel(); pivot.add(w); wheels.push(w); if (f) fronts.push(pivot);
  }
  const servo = box(0.4, 0.2, 0.22, mat(0x2b62c9, { roughness: 0.5 })); servo.position.set(1.5, 0.52, 0); car.add(servo);
  // ultrasonic module on the nose
  const us = new THREE.Group(); us.position.set(2.1, 0.62, 0); car.add(us);
  us.add(box(0.05, 0.3, 0.72, mat(0x1f4fa8, { roughness: 0.5 })));
  for (const z of [-0.19, 0.19]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.16, 24), mat(0xd5dae1, { metalness: 1, roughness: 0.3 })); c.rotation.z = Math.PI / 2; c.position.set(0.09, 0, z); us.add(c); }
  // camera head on the pan-tilt bracket
  const mast = box(0.12, 0.75, 0.12, acrylic); mast.position.set(1.72, 0.95, 0); car.add(mast);
  const head = new THREE.Group(); head.position.set(1.75, 1.55, 0); car.add(head);
  head.add(box(0.12, 0.38, 0.38, mat(0x1d6b3c, { roughness: 0.5 })));
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 16), mat(0x0b0c0f, { metalness: 0.6, roughness: 0.2 })); lens.rotation.z = Math.PI / 2; lens.position.x = 0.1; head.add(lens);
  // IR tracker under the nose, with its three indicator LEDs
  const irBoard = box(0.18, 0.04, 0.62, mat(0x1d3f8a)); irBoard.position.set(1.95, 0.12, 0); car.add(irBoard);
  const irLeds = [-1, 0, 1].map((k) => {
    const s = glowSprite(0xff2a3c, 0.26); s.position.set(1.95, 0.09, -k * 0.2); car.add(s); return s;
  });
  // WS2812 corner LEDs: turn signals / hazard lights
  const leds = [[2.05, -0.5, 'left'], [2.05, 0.5, 'right'], [-0.55, -0.5, 'left'], [-0.55, 0.5, 'right']].map(([x, z, sd]) => {
    const s = glowSprite(0xffa31a, 0.5); s.position.set(x, 0.5, z); s.userData.side = sd; car.add(s); return s;
  });

  /* sensor overlays (layer 1: shown in the 3D view, not in the robot's own camera) */
  const ov = (o) => { o.traverse((c) => c.layers.set(1)); scene.add(o); return o; };
  const beamGeo = new THREE.ConeGeometry(1, 1, 24, 1, true).translate(0, -0.5, 0).rotateZ(Math.PI / 2);
  const beam = ov(new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide })));
  const roiMat = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const quadGeo = () => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3)); g.setIndex([0, 1, 2, 0, 2, 3]); return g; };
  const roiLow = ov(new THREE.Mesh(quadGeo(), roiMat(0xff8c00))), roiHigh = ov(new THREE.Mesh(quadGeo(), roiMat(0xffe14d))), blueBand = ov(new THREE.Mesh(quadGeo(), roiMat(0x3b82f6)));
  const frustum = ov(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(24), 3)), new THREE.LineBasicMaterial({ color: 0x3ee6ff, transparent: true, opacity: 0.35 })));
  const setQuad = (mesh, cp, u0, u1, v0, v1) => {
    const c = [[u0, v1], [u1, v1], [u1, v0], [u0, v0]].map(([u, v]) => unproject(cp, u, v));
    if (c.some((p) => !p || Math.hypot(p.x - cp.x, p.y - cp.y) > 30)) { mesh.visible = false; return; }
    mesh.visible = true;
    const a = mesh.geometry.attributes.position;
    c.forEach((p, i) => a.setXYZ(i, p.x, 0.02, -p.y)); a.needsUpdate = true; mesh.geometry.computeBoundingSphere();
  };

  /* on-board camera → cockpit feed */
  const fcam = new THREE.PerspectiveCamera(48.8, 4 / 3, 0.05, 80);
  const FW = 320, FH = 240;
  const rt = new THREE.WebGLRenderTarget(FW, FH);
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const px = new Uint8Array(FW * FH * 4);
  const fctx = feed ? feed.getContext('2d', { willReadFrequently: true }) : null;
  const img = fctx ? fctx.createImageData(FW, FH) : null;
  const mask = fctx ? document.createElement('canvas') : null;
  if (mask) { mask.width = FW; mask.height = FH; }
  const mctx = mask ? mask.getContext('2d') : null, mimg = mctx ? mctx.createImageData(FW, FH) : null;
  const aimFeed = (cp) => {
    fcam.position.set(cp.x, cp.h, -cp.y);
    const d = new THREE.Vector3(Math.cos(cp.th) * Math.cos(cp.tilt), Math.sin(cp.tilt), -Math.sin(cp.th) * Math.cos(cp.tilt));
    fcam.lookAt(fcam.position.clone().add(d));
  };
  const drawFeed = (cp) => {
    aimFeed(cp);
    const fog = scene.fog; scene.fog = null; const bg = scene.background; scene.background = new THREE.Color(0x2a2f38);
    renderer.setRenderTarget(rt); renderer.render(scene, fcam); renderer.setRenderTarget(null);
    scene.fog = fog; scene.background = bg;
    renderer.readRenderTargetPixels(rt, 0, 0, FW, FH, px);
    const d = img.data, md = mimg.data, mode = S.step;
    let reds = 0;
    for (let y = 0; y < FH; y++) {
      const src = (FH - 1 - y) * FW * 4, dst = y * FW * 4;
      for (let x = 0; x < FW * 4; x += 4) {
        const r = px[src + x], g = px[src + x + 1], b = px[src + x + 2];
        // a little sensor noise
        const n = (Math.random() - 0.5) * 10;   // sensor noise, ~camera exposure
        d[dst + x] = r * 0.8 + n; d[dst + x + 1] = g * 0.8 + n; d[dst + x + 2] = b * 0.82 + n; d[dst + x + 3] = 255;
        // HSV red mask (camera_line3.get_red_mask: H<10 or H>160, S>100, V>100)
        const isRed = r > 100 && r > g * 1.8 && r > b * 1.8;
        const v = isRed ? 255 : 0; if (isRed) reds++;
        md[dst + x] = md[dst + x + 1] = md[dst + x + 2] = v; md[dst + x + 3] = 255;
      }
    }
    fctx.putImageData(img, 0, 0);
    const g = fctx;
    g.font = '700 15px "JetBrains Mono", monospace'; g.lineWidth = 1;
    const txt = (s, x, y, c) => { g.fillStyle = 'rgba(0,0,0,.55)'; g.fillText(s, x + 1, y + 1); g.fillStyle = c; g.fillText(s, x, y); };
    if (mode === 'Camera Line' && S.cam) {
      // the overlay camera_line3.process_frame draws on the frame
      const L = (y, c) => { g.strokeStyle = c; g.beginPath(); g.moveTo(0, y); g.lineTo(FW, y); g.stroke(); };
      L(FH * 0.7, '#ff8c00'); L(FH * 0.9, '#ff8c00'); L(FH * 0.2, '#ffff00'); L(FH * 0.4, '#ffff00');
      g.strokeStyle = '#0000ff'; g.beginPath(); g.moveTo(FW / 2, 0); g.lineTo(FW / 2, FH); g.stroke();
      const lo = S.cam.low && [S.cam.low.u * FW, S.cam.low.v * FH], hi = S.cam.high && [S.cam.high.u * FW, S.cam.high.v * FH];
      if (lo && hi) { g.strokeStyle = '#ff00ff'; g.lineWidth = 2; g.beginPath(); g.moveTo(...lo); g.lineTo(...hi); g.stroke(); g.lineWidth = 1; }
      for (const [p, c] of [[lo, '#00ff00'], [hi, '#00ffff']]) if (p) { g.fillStyle = c; g.beginPath(); g.arc(p[0], p[1], 4, 0, 7); g.fill(); }
      const col = S.cam.dir.startsWith('URGENCE') ? '#ff6400' : S.cam.dir.startsWith('COUPE') ? '#ff3c96' : S.cam.dir === 'LIGNE PERDUE' ? '#ff3030' : '#00ff00';
      txt(`STRAT: ${S.cam.dir}`, 8, 18, col);
      txt(`Servo Delta: ${S.cam.delta}deg | Vitesse: ${S.cam.speed}%`, 8, FH - 9, '#ffffff');
      // HSV mask thumbnail, computed from these pixels
      mctx.putImageData(mimg, 0, 0);
      g.fillStyle = '#000'; g.fillRect(FW - 86, 6, 80, 60); g.drawImage(mask, FW - 85, 7, 78, 58);
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.strokeRect(FW - 86.5, 6.5, 80, 60);
      txt('mask HSV', FW - 84, 82, '#cfd6de');
    } else if (mode === 'Line following' || mode === 'Obstacles') {
      // final.py watches rows 450..480 for the blue tape that ends the zone
      g.strokeStyle = S.blue > 400 ? '#3b82f6' : 'rgba(120,170,255,.7)'; g.setLineDash([4, 3]); g.strokeRect(1.5, FH * 0.9375, FW - 3, FH * 0.0625 - 1.5); g.setLineDash([]);
      txt(`balise bleue : ${S.blue} px`, 8, FH * 0.93 - 4, S.blue > 400 ? '#60a5fa' : '#cfd6de');
      txt(`IR ${S.ir.map((v) => (v ? '●' : '○')).join(' ')}  ${S.irAction}`, 8, 18, '#ffffff');
      txt(`US ${S.distMm >= 4000 ? '> 4000' : S.distMm} mm`, 8, 33, S.emergency ? '#ff5050' : '#ffd166');
    } else if (mode === 'Labyrinthe') {
      txt(`US ${S.distMm >= 4000 ? '> 4000' : S.distMm} mm`, 8, 18, S.emergency ? '#ff5050' : '#ffd166');
      if (S.arrow) {
        const q = arrowQuads.find((a) => a.wall === S.arrow.wall);
        const pts = q && q.pts.map(([x, y, z]) => project(cp, x, y, z));
        if (pts && pts.every(Boolean)) {
          g.strokeStyle = '#00ff00'; g.lineWidth = 3; g.beginPath();
          pts.forEach((p, i) => (i ? g.lineTo(p.u * FW, p.v * FH) : g.moveTo(p.u * FW, p.v * FH))); g.closePath(); g.stroke(); g.lineWidth = 1;
        }
        txt(`flèche : ${S.arrow.dir === 'left' ? 'GAUCHE' : 'DROITE'}`, 8, FH - 9, '#00ff00');
      }
    }
    return reds;
  };

  /* view */
  const camPos = new THREE.Vector3(-14, 10, 9), camLook = new THREE.Vector3();
  let wide = 1;
  st.onResize = (w, h) => { wide = w / h; };
  let hold = 0, lastStep = '', lastLog = 0, uiT = 0, feedT = 0;
  const TIME_SCALE = 2;
  if (reduceMotion) { while (S.step !== 'Camera Line' || S.stepT < 3.2) sim.step(0.05); }
  const tmp = new THREE.Vector3();

  st.tick = (dt, t) => {
    if (S.done) { hold += dt; if (hold > 3.5) { sim.reset(); hold = 0; lastLog = 0; } }
    else sim.step(dt * TIME_SCALE);

    // car pose
    car.position.set(S.x, 0, -S.y); car.rotation.y = S.th;
    const spin = S.v * dt * TIME_SCALE / 0.33;
    wheels.forEach((w) => { w.rotation.z -= spin; });
    fronts.forEach((f) => { f.rotation.y = (S.steer * 0.674 * Math.PI) / 180; });
    head.rotation.z = ((S.camAngle - 90) * Math.PI) / 180;
    irLeds.forEach((s, i) => { s.material.opacity = S.ir[i] ? 1 : 0.08; });
    const blink = Math.floor(t * 3) % 2 === 0;
    leds.forEach((s) => { s.material.opacity = (S.leds === 'hazard' || S.leds === s.userData.side) && blink ? 1 : 0; });

    // ultrasonic beam: length = measured distance
    const c = Math.cos(S.th), s = Math.sin(S.th);
    const len = Math.min(S.distMm / 100, 6) - 0.05;
    beam.position.set(S.x + c * 2.2, 0.62, -(S.y + s * 2.2)); beam.rotation.y = S.th;
    beam.scale.set(len, Math.tan(0.13) * len, Math.tan(0.13) * len);
    beam.material.color.setHex(S.emergency ? 0xff4d5e : 0xffd166);
    beam.material.opacity = S.emergency ? 0.34 : 0.14;

    // camera footprint: ROI bands on the floor (camera line), blue-tape band (IR / obstacles)
    const cp = camPose(S);
    const camLine = S.step === 'Camera Line', irZone = S.step === 'Line following' || S.step === 'Obstacles';
    setQuad(roiLow, cp, 0, 1, 0.7, 0.9); setQuad(roiHigh, cp, 0, 1, 0.2, 0.4); setQuad(blueBand, cp, 0, 1, 0.9375, 1);
    roiLow.material.opacity += ((camLine ? 0.28 : 0) - roiLow.material.opacity) * Math.min(1, dt * 6);
    roiHigh.material.opacity = roiLow.material.opacity * 0.9;
    blueBand.material.opacity += ((irZone ? 0.25 : 0) - blueBand.material.opacity) * Math.min(1, dt * 6);
    {
      const a = frustum.geometry.attributes.position, o = [cp.x, cp.h, -cp.y];
      [[0, 1], [1, 1], [1, 0], [0, 0]].forEach(([u, v], i) => {
        const g = unproject(cp, u, v);
        const p = g && Math.hypot(g.x - cp.x, g.y - cp.y) < 12 ? [g.x, 0.02, -g.y] : (() => { aimFeed(cp); tmp.set((u - 0.5) * 2, (0.5 - v) * 2, 0.5).unproject(fcam).sub(fcam.position).normalize().multiplyScalar(6).add(fcam.position); return [tmp.x, tmp.y, tmp.z]; })();
        a.setXYZ(i * 2, ...o); a.setXYZ(i * 2 + 1, ...p);
      });
      a.needsUpdate = true; frustum.geometry.computeBoundingSphere();
    }

    // chase camera, raised over the labyrinth walls
    const laby = S.step.includes('Labyrinthe') || S.done;
    const back = laby ? 9 : 11, upH = laby ? 13 : 7.5, k = Math.min(1, dt * 1.6);
    const side2 = pointer.x * 4;
    tmp.set(S.x - c * back - s * side2, upH - pointer.y * 1.5, -(S.y - s * back + c * side2));
    if (wide < 1.1) tmp.y += 3;
    camPos.lerp(tmp, k);
    camLook.lerp(tmp.set(S.x + c * 3, 0.5, -(S.y + s * 3)), Math.min(1, dt * 2.5));
    camera.position.copy(camPos); camera.lookAt(camLook);

    // cockpit feed (~15 fps) and state
    feedT += dt;
    if (fctx && feedT > 1 / 15) { feedT = 0; drawFeed(cp); }
    uiT += dt;
    if (uiT > 0.1 || S.step !== lastStep) {
      uiT = 0; lastStep = S.step;
      const fresh = S.log.filter((l) => l.t > lastLog || (lastLog === 0 && l.t === 0));
      if (fresh.length) lastLog = S.log[S.log.length - 1].t + 1e-6;
      onEvent({
        step: S.step, running: !S.done && Math.abs(S.speedCmd) > 0, done: S.done, log: S.log.slice(-6), fresh: fresh.length,
        ir: S.ir, us: S.distMm, steer: Math.round(S.steer), speed: Math.round(Math.abs(S.speedCmd)) * Math.sign(S.dir), cam: S.camAngle, t: S.t,
      });
    }
  };
  return st;
}
