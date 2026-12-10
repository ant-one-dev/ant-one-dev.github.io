// Vigibot mission simulator (no rendering): a kinematic model of the Adeept PiCar-B driven by the
// behaviours of the team's code (work/final.py, t11_threads.py, test_avoid.py, camera_line3.py,
// labyrinthe_threads.py, transitions.py). Units: 1 = 10 cm. 2D frame: x east, y north, heading CCW.

export const CTRL_DT = 0.05;                 // CTRL_INTERVAL / sensor interval
const PHYS_DT = 0.01;
const SPEED_K = 0.07;                        // units/s per % of motor power
const WHEELBASE = 1.5;
const STEER_K = 0.674;                       // servo degrees → road-wheel degrees (linkage)
export const STEER_SOFT_DEG = 15, STEER_HARD_DEG = 35;
const SPEED_HIGH = 40, SPEED_NORMAL_PCT = 30, SPEED_TURNING_PCT = 20, SPEED_BACKWARD = 30, SPEED_SLOW_PCT = 20;
const OBSTACLE_MM = 150, LABY_MM = 350;
// camera_line3.py
const SPEED_MAX_PCT = 48, SPEED_MIN_PCT = 37, MAX_STEER_DELTA = 45;
const THRESHOLD_DEADZONE = 5, ALPHA_SMOOTHING = 0.35, THRESHOLD_URGENCY = 30;
const WEIGHT_POSITION = 0.65, WEIGHT_DIRECTION = 0.35;
// geometry of the car (reference point: rear axle centre)
export const IR_FWD = 1.95, IR_SPACING = 0.2, LINE_HALF = 0.125;
export const US_FWD = 2.15, CAM_FWD = 1.75, CAM_H = 1.55;
export const CAM_VFOV = 48.8, CAM_ASPECT = 4 / 3;
const IMG_W = 640, IMG_H = 480;

/* ── course ── */
function path(x, y, th, cmds, ds = 0.05) {
  const pts = [{ x, y, th }];
  for (const [k, a, b] of cmds) {
    if (k === 'S') {
      const n = Math.max(1, Math.round(a / ds));
      for (let i = 0; i < n; i++) { x += Math.cos(th) * a / n; y += Math.sin(th) * a / n; pts.push({ x, y, th }); }
    } else {
      const ang = (b * Math.PI) / 180, n = Math.max(2, Math.round((Math.abs(ang) * a) / ds)), s = Math.sign(ang);
      const cx = x - Math.sin(th) * a * s, cy = y + Math.cos(th) * a * s;
      for (let i = 0; i < n; i++) {
        th += ang / n;
        x = cx + Math.sin(th) * a * s; y = cy - Math.cos(th) * a * s;
        pts.push({ x, y, th });
      }
    }
  }
  return pts;
}
const last = (a) => a[a.length - 1];
const tapeAt = (p, along = 0) => ({ x: p.x + Math.cos(p.th) * along, y: p.y + Math.sin(p.th) * along, th: p.th, w: 1.0, l: 0.5 });

export function buildCourse() {
  // Z1 — black line, infrared tracker
  const z1 = path(0, 0, 0, [['S', 4], ['A', 5, 75], ['S', 2.5], ['A', 4, -150], ['S', 2.5], ['A', 5, 75], ['S', 3.5]]);
  const t1 = tapeAt(last(z1), 0);
  // Z2 — the black line goes on, with crates on it
  const z2 = path(last(z1).x, last(z1).y, last(z1).th, [['S', 9], ['A', 7, 50], ['S', 9], ['A', 7, -50], ['S', 4]]);
  const crates = [];
  const onZ2 = (s) => z2[Math.round(s / 0.05)];
  for (const s of [7.5, 19.5]) { const p = onZ2(s); crates.push({ x: p.x, y: p.y, th: p.th, w: 1.2, l: 1.2, h: 1.0 }); }
  const t2 = tapeAt(last(z2), 0);
  // Z3 — red line, camera
  const z3 = path(last(z2).x, last(z2).y, last(z2).th, [['S', 3], ['A', 6, 80], ['S', 2], ['A', 4.4, -110], ['S', 3], ['A', 6, 70], ['S', 2], ['A', 4, -30], ['S', 5]]);
  const t3 = tapeAt(z3[z3.length - 1 - Math.round(1.2 / 0.05)], 0);
  // Z4 — labyrinth: corridors 7 units wide, arrows on the end walls
  const e = last(z3);
  const W = 7;
  const legs = [];
  let px = e.x + Math.cos(e.th) * 3.2, py = e.y + Math.sin(e.th) * 3.2, th = e.th;
  const turns = ['left', 'right', null];
  const lens = [10, 10, 8];
  for (let i = 0; i < lens.length; i++) {
    const L = lens[i];
    legs.push({ x0: px, y0: py, th, len: L, turn: turns[i] });
    px += Math.cos(th) * L; py += Math.sin(th) * L;
    if (turns[i]) th += (turns[i] === 'left' ? 1 : -1) * Math.PI / 2;
  }
  // walls from the legs: each leg is a box corridor; junction squares at the leg ends
  const walls = [];
  const seg = (ax, ay, bx, by, arrow = null) => walls.push({ ax, ay, bx, by, arrow });
  const P = (l, f, s) => [l.x0 + Math.cos(l.th) * f - Math.sin(l.th) * s, l.y0 + Math.sin(l.th) * f + Math.cos(l.th) * s];
  const h = W / 2;
  legs.forEach((l, i) => {
    const start = i === 0 ? -1 : h, end = l.turn ? l.len - h : l.len;
    const inner = l.turn === 'left' ? 1 : -1;   // the side of the turn stays open at the junction
    // side walls along the leg
    let [a, b] = [P(l, start, h), P(l, end, h)]; seg(a[0], a[1], b[0], b[1]);
    [a, b] = [P(l, start, -h), P(l, end, -h)]; seg(a[0], a[1], b[0], b[1]);
    if (l.turn) {
      // outer wall of the junction and the end wall with the arrow
      const o = -inner;
      [a, b] = [P(l, end, o * h), P(l, l.len + h, o * h)]; seg(a[0], a[1], b[0], b[1]);
      [a, b] = [P(l, l.len + h, -h), P(l, l.len + h, h)]; seg(a[0], a[1], b[0], b[1], l.turn);
    }
  });
  const fl = legs[legs.length - 1];
  const finish = { x: fl.x0 + Math.cos(fl.th) * (fl.len - 2), y: fl.y0 + Math.sin(fl.th) * (fl.len - 2), th: fl.th, w: W - 0.6, l: 0.9 };
  return {
    lines: [{ color: 'black', pts: z1.concat(z2) }, { color: 'red', pts: z3 }],
    tapes: [t1, t2, t3], crates, walls, legs, finish, start: { x: -1.2, y: 0, th: 0 },
  };
}

/* ── geometry helpers ── */
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function distToLine(pts, x, y) {
  let best = 1e9;
  for (let i = 0; i < pts.length; i += 1) { const dx = pts[i].x - x, dy = pts[i].y - y, d = dx * dx + dy * dy; if (d < best) best = d; }
  return Math.sqrt(best);
}
function inRect(r, x, y, pad = 0) {
  const dx = x - r.x, dy = y - r.y, c = Math.cos(r.th), s = Math.sin(r.th);
  const a = dx * c + dy * s, b = -dx * s + dy * c;
  return Math.abs(a) <= r.l / 2 + pad && Math.abs(b) <= r.w / 2 + pad;
}
function raySeg(ox, oy, dx, dy, ax, ay, bx, by) {
  const ex = bx - ax, ey = by - ay, den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-9) return Infinity;
  const t = ((ax - ox) * ey - (ay - oy) * ex) / den, u = ((ax - ox) * dy - (ay - oy) * dx) / den;
  return t > 0 && u >= 0 && u <= 1 ? t : Infinity;
}
function rectSegs(r) {
  const c = Math.cos(r.th), s = Math.sin(r.th), L = r.l / 2, W = r.w / 2;
  const P = (a, b) => [r.x + a * c - b * s, r.y + a * s + b * c];
  const q = [P(L, W), P(-L, W), P(-L, -W), P(L, -W)];
  return q.map((p, i) => [...p, ...q[(i + 1) % 4]]);
}

/* ── camera model (shared with the renderer) ── */
export function camPose(st) {
  const tilt = (st.camAngle - 90) * Math.PI / 180;      // servo 90 = level, 60 = 30° down
  return { x: st.x + Math.cos(st.th) * CAM_FWD, y: st.y + Math.sin(st.th) * CAM_FWD, h: CAM_H, th: st.th, tilt };
}
const TV = Math.tan((CAM_VFOV / 2) * Math.PI / 180), TH = TV * CAM_ASPECT;
// world floor point → normalized image coords (0..1, y from the top) and depth
export function project(cp, x, y, z = 0) {
  const dx = x - cp.x, dy = y - cp.y, dz = z - cp.h;
  const f = dx * Math.cos(cp.th) + dy * Math.sin(cp.th), l = -dx * Math.sin(cp.th) + dy * Math.cos(cp.th);
  const ct = Math.cos(cp.tilt), st = Math.sin(cp.tilt);
  const zc = f * ct + dz * st, up = -f * st + dz * ct;
  if (zc < 0.05) return null;
  return { u: 0.5 - l / zc / (2 * TH), v: 0.5 - up / zc / (2 * TV), z: zc };
}
// image point → floor point
export function unproject(cp, u, v) {
  const l = -(u - 0.5) * 2 * TH, up = -(v - 0.5) * 2 * TV;
  const ct = Math.cos(cp.tilt), st = Math.sin(cp.tilt);
  const f = ct - up * st, dz = st + up * ct;            // direction for zc = 1
  if (dz >= -1e-6) return null;
  const k = -cp.h / dz;
  return { x: cp.x + (f * Math.cos(cp.th) - l * Math.sin(cp.th)) * k, y: cp.y + (f * Math.sin(cp.th) + l * Math.cos(cp.th)) * k };
}

/* ── simulator ── */
export const STEPS = ['Line following', 'Calibration Obstacles', 'Obstacles', 'Calibration Ligne Rouge', 'Camera Line', 'Calibration Labyrinthe', 'Labyrinthe', 'Mission terminée'];

export function createSim(course = buildCourse()) {
  const black = course.lines[0].pts, red = course.lines[1].pts;
  const st = {
    x: 0, y: 0, th: 0, v: 0, steer: 0, steerCmd: 0, speedCmd: 0, dir: 1, camAngle: 60, odo: 0,
    step: STEPS[0], running: true, t: 0, stepT: 0,
    ir: [0, 0, 0], irAction: 'STRAIGHT', distMm: 4000, emergency: false, leds: 'off',
    cam: null, blue: 0, arrow: null, log: [], done: false,
  };
  const ctl = { last_turn: 0, already_lost: false, lost_time: 0, maneuver: false, post_manuver: false, post_time: 0, smoothed: 0, avoid: 'idle', avoidT: 0, side: 1, dl: 0, dr: 0, laby: 'drive', labyT: 0, leg: 0, turnDir: null, seq: [] };
  const log = (lvl, tag, msg) => {
    const ts = st.t.toFixed(2).padStart(6, ' ');
    st.log.push({ t: st.t, lvl, text: `${ts} ${lvl.padEnd(7)} [${tag}] ${msg}` });
    if (st.log.length > 40) st.log.shift();
  };
  const drive = (dir, pct) => { st.dir = dir; st.speedCmd = pct; };
  const stop = () => { st.speedCmd = 0; };
  const steerTo = (deg) => { st.steerCmd = deg; };        // + = left (servo delta from 90)
  const setStep = (s) => {
    if (s === st.step) return;
    st.step = s; st.stepT = 0;
  };

  function reset() {
    Object.assign(st, { x: course.start.x, y: course.start.y, th: course.start.th, v: 0, steer: 0, steerCmd: 0, speedCmd: 0, dir: 1, camAngle: 60, odo: 0, step: STEPS[0], t: 0, stepT: 0, done: false, emergency: false, arrow: null, log: [] });
    Object.assign(ctl, { last_turn: 0, already_lost: false, maneuver: false, post_manuver: false, smoothed: 0, avoid: 'idle', laby: 'drive', leg: 0, seq: [] });
    log('INFO', 'SYS', 'Cockpit Vigibot — serveur Flask :5001 · hotspot Wi-Fi actif');
    log('INFO', 'CTRL', "Étape initiale → 'Line following' (caméra 60°)");
  }

  /* sensors */
  function readIR() {
    const c = Math.cos(st.th), s = Math.sin(st.th);
    const fx = st.x + c * IR_FWD, fy = st.y + s * IR_FWD;
    // left, middle, right (1 = on the black tape)
    st.ir = [1, 0, -1].map((k) => (distToLine(black, fx - s * k * IR_SPACING, fy + c * k * IR_SPACING) < LINE_HALF ? 1 : 0));
    const [l, m, r] = st.ir, key = `${l}${m}${r}`;
    const T = { '010': 'STRAIGHT', '110': 'TURN_LEFT_SOFT', '011': 'TURN_RIGHT_SOFT', '100': 'TURN_LEFT_HARD', '001': 'TURN_RIGHT_HARD', '111': 'INTERSECTION', '000': 'LINE_LOST' };
    st.irAction = T[key] || 'LINE_LOST';
  }
  function readUS() {
    const c = Math.cos(st.th), s = Math.sin(st.th);
    const ox = st.x + c * US_FWD, oy = st.y + s * US_FWD;
    let best = 40;
    for (const da of [-0.26, -0.13, 0, 0.13, 0.26]) {
      const dx = Math.cos(st.th + da), dy = Math.sin(st.th + da);
      for (const w of course.walls) best = Math.min(best, raySeg(ox, oy, dx, dy, w.ax, w.ay, w.bx, w.by));
      for (const r of course.crates) for (const g of rectSegs(r)) best = Math.min(best, raySeg(ox, oy, dx, dy, ...g));
    }
    st.distMm = Math.round(best * 100);
  }
  // camera: blue tape in the bottom band (final.py: rows 450..480, > 400 px)
  function readBlue(cp) {
    let n = 0;
    for (let i = 0; i < 16; i++) {
      const g = unproject(cp, (i + 0.5) / 16, 0.9375 + ((i % 2) + 0.5) * 0.03125);
      if (g && course.tapes.some((t) => inRect(t, g.x, g.y))) n++;
    }
    st.blue = Math.round((n / 16) * 19200);
    return st.blue > 400;
  }
  // camera: red line moments in the two ROI bands (camera_line3.process_frame)
  function readRed(cp) {
    const bands = [[0.70, 0.90], [0.20, 0.40]], acc = [[0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < red.length; i += 2) {
      const p = red[i], nx = -Math.sin(p.th), ny = Math.cos(p.th);
      for (const k of [-0.08, 0, 0.08]) {
        const q = project(cp, p.x + nx * k, p.y + ny * k);
        if (!q || q.u < 0 || q.u > 1) continue;
        const wgt = 1 / (q.z * q.z);
        bands.forEach(([a, b], j) => { if (q.v >= a && q.v <= b) { acc[j][0] += wgt; acc[j][1] += wgt * q.u; acc[j][2] += wgt * q.v; } });
      }
    }
    const pt = acc.map(([w, su, sv]) => (w > 0.4 ? { u: su / w, v: sv / w } : null));
    return { low: pt[0], high: pt[1] };
  }

  /* behaviours */
  function irFollow(dt) {
    readIR();
    const a = st.irAction;
    if (ctl.maneuver) {                       // movement_manuver: reverse in an arc until a sensor sees the line
      if (a === 'LINE_LOST') {
        if (ctl.last_turn < 0) { steerTo(-STEER_SOFT_DEG); drive(-1, SPEED_BACKWARD); }
        else if (ctl.last_turn > 0) { steerTo(STEER_SOFT_DEG); drive(-1, SPEED_TURNING_PCT); }
        else { steerTo(0); drive(-1, SPEED_TURNING_PCT); }
      } else {
        ctl.already_lost = false; ctl.maneuver = false; ctl.post_time = st.t; ctl.post_manuver = ctl.last_turn !== 0;
        log('INFO', 'CTRL', 'Ligne retrouvée → reprise du suivi');
      }
      return;
    }
    if (ctl.post_manuver && st.t <= ctl.post_time + 0.4 && a !== 'LINE_LOST') {
      const lt = ctl.last_turn;
      steerTo(lt === 0 ? 0 : (lt > 0 ? -1 : 1) * (Math.abs(lt) === 2 ? STEER_HARD_DEG : STEER_SOFT_DEG));
      drive(1, lt === 0 ? SPEED_BACKWARD : SPEED_TURNING_PCT);
      return;
    }
    ctl.post_manuver = false;
    if (a === 'STRAIGHT' || a === 'INTERSECTION') { steerTo(0); drive(1, ctl.last_turn === 0 ? SPEED_HIGH : SPEED_NORMAL_PCT); ctl.already_lost = false; }
    else if (a === 'TURN_LEFT_SOFT') { steerTo(STEER_SOFT_DEG); drive(1, SPEED_TURNING_PCT); ctl.last_turn = -1; ctl.already_lost = false; }
    else if (a === 'TURN_RIGHT_SOFT') { steerTo(-STEER_SOFT_DEG); drive(1, SPEED_TURNING_PCT); ctl.last_turn = 1; ctl.already_lost = false; }
    else if (a === 'TURN_LEFT_HARD') { steerTo(STEER_HARD_DEG); drive(1, SPEED_TURNING_PCT); ctl.last_turn = -2; ctl.already_lost = false; }
    else if (a === 'TURN_RIGHT_HARD') { steerTo(-STEER_HARD_DEG); drive(1, SPEED_TURNING_PCT); ctl.last_turn = 2; ctl.already_lost = false; }
    else {
      if (!ctl.already_lost) {
        log('WARNING', 'CTRL', `Ligne perdue, le dernier virage était ${ctl.last_turn}`);
        stop(); steerTo(0); ctl.lost_time = st.t; ctl.already_lost = true;
      } else if (st.t <= ctl.lost_time + 0.3) {
        if (Math.abs(ctl.last_turn) <= 1) { steerTo(0); drive(1, SPEED_BACKWARD); } else ctl.maneuver = true;
      } else { ctl.maneuver = true; ctl.last_turn = 0; }
    }
  }

  function avoid() {                                   // test_avoid.thread_avoidance
    const e = st.t - ctl.avoidT;
    const go = (ph) => { ctl.avoid = ph; ctl.avoidT = st.t; };
    switch (ctl.avoid) {
      case 'scan_left': steerTo(STEER_HARD_DEG); drive(1, SPEED_SLOW_PCT); if (e >= 0.25) { ctl.dl = st.distMm; log('INFO', 'AVOID', `scan gauche : ${ctl.dl} mm`); go('scan_left_undo'); } break;
      case 'scan_left_undo': steerTo(STEER_HARD_DEG); drive(-1, SPEED_SLOW_PCT); if (e >= 0.25) go('scan_right'); break;
      case 'scan_right': steerTo(-STEER_HARD_DEG); drive(1, SPEED_SLOW_PCT); if (e >= 0.25) { ctl.dr = st.distMm; log('INFO', 'AVOID', `scan droite : ${ctl.dr} mm`); go('scan_right_undo'); } break;
      case 'scan_right_undo': steerTo(-STEER_HARD_DEG); drive(-1, SPEED_SLOW_PCT); if (e >= 0.25) {
        ctl.side = ctl.dl >= ctl.dr ? 1 : -1;
        log('INFO', 'AVOID', `contournement par la ${ctl.side > 0 ? 'gauche' : 'droite'}`);
        go('back');
      } break;
      case 'back': steerTo(0); drive(-1, SPEED_SLOW_PCT); if (e >= 0.7) go('turn_out'); break;
      case 'turn_out': steerTo(ctl.side * STEER_HARD_DEG); drive(1, SPEED_SLOW_PCT); if (e >= 1.6) go('bypass'); break;
      case 'bypass': steerTo(0); drive(1, SPEED_SLOW_PCT); if (e >= 2.2) go('turn_in'); break;
      case 'turn_in': steerTo(-ctl.side * STEER_HARD_DEG); drive(1, SPEED_SLOW_PCT); if (e >= 3.2) go('rejoin'); break;
      case 'rejoin': {
        readIR(); steerTo(e > 2.5 ? -ctl.side * STEER_SOFT_DEG : 0); drive(1, SPEED_SLOW_PCT);
        if (st.irAction !== 'LINE_LOST') { log('INFO', 'AVOID', 'ligne retrouvée → suivi IR'); ctl.avoid = 'idle'; ctl.maneuver = false; ctl.already_lost = false; ctl.last_turn = ctl.side > 0 ? 2 : -2; }
        break;
      }
    }
  }

  function cameraLine(cp) {
    const { low, high } = readRed(cp);
    const W = IMG_W, cx = W / 2, sc = W / 640;
    const pl = low && { x: low.u * W, y: low.v * IMG_H }, ph = high && { x: high.u * W, y: high.v * IMG_H };
    let target = 0, seen = false, dir = 'RECHERCHE LIGNE', bypass = false, slow = false;
    if (pl) {
      seen = true;
      const err = pl.x - cx, base = (err / cx) * MAX_STEER_DELTA;
      if (Math.abs(err) > THRESHOLD_URGENCY * sc) { target = base; dir = 'URGENCE CRITIQUE BAS'; bypass = true; }
      else if (ph) {
        const dx = ph.x - pl.x, dy = pl.y - ph.y, ang = Math.atan2(dx, dy) * 180 / Math.PI;
        if (Math.abs(ang) > 20) { target = Math.sign(dx || err) * MAX_STEER_DELTA; dir = `COUPE-FILE ANTICIPÉ (${Math.round(ang)}°)`; slow = true; bypass = true; }
        else {
          const mid = (pl.x + ph.x) / 2, aPos = ((mid - cx) / cx) * MAX_STEER_DELTA, aDir = (ang / 45) * MAX_STEER_DELTA;
          if (Math.abs(err) > 15 * sc && Math.abs(dx) < 12 * sc) { target = aPos * 0.85 + aDir * 0.15; dir = 'COMBO VERTICALE'; }
          else { target = aPos * WEIGHT_POSITION + aDir * WEIGHT_DIRECTION; dir = 'COMBO DIRECT + POS'; }
        }
      } else { target = base * 1.3; dir = 'SUIVI SIMPLE BAS'; bypass = true; }
    } else if (ph) { seen = true; target = ((ph.x - cx) / cx) * MAX_STEER_DELTA * 1.2; dir = 'ACCROCHE SECU HAUT'; }
    let delta = 0, speed = 0;
    if (seen) {
      ctl.smoothed = bypass ? target : ALPHA_SMOOTHING * target + (1 - ALPHA_SMOOTHING) * ctl.smoothed;
      delta = Math.abs(ctl.smoothed) <= THRESHOLD_DEADZONE ? 0 : Math.max(-MAX_STEER_DELTA, Math.min(MAX_STEER_DELTA, ctl.smoothed));
      speed = slow ? SPEED_MIN_PCT : Math.round(SPEED_MAX_PCT - (Math.abs(delta) / MAX_STEER_DELTA) * (SPEED_MAX_PCT - SPEED_MIN_PCT));
    } else dir = 'LIGNE PERDUE';
    // image x grows to the right; servo delta + = left
    steerTo(-delta * (STEER_HARD_DEG / MAX_STEER_DELTA)); if (speed > 0) drive(1, speed); else stop();
    st.cam = { low, high, dir, delta: Math.round(delta), speed, seen };
  }

  // labyrinthe_threads.thread_drive + CameraDetection.adjust_position
  function corridorError() {
    const l = course.legs[Math.min(ctl.leg, course.legs.length - 1)];
    const dx = st.x - l.x0, dy = st.y - l.y0;
    const lat = -dx * Math.sin(l.th) + dy * Math.cos(l.th);
    const head = wrap(st.th - l.th);
    const e = lat * 0.5 + head * 3;                           // > 0: drifting / pointing left
    return Math.abs(e) < 0.35 ? 'straight' : e > 0 ? 'right' : 'left';
  }
  function L_turnSeq(dir) {
    const s = dir === 'left' ? 1 : -1, H = STEER_HARD_DEG, q = [];
    q.push([0, 1, SPEED_HIGH, 0.6]);
    for (let i = 0; i < 5; i++) { q.push([s * H, 1, SPEED_HIGH, 0.20]); q.push([-s * H, -1, SPEED_HIGH, 0.15]); }
    q.push([s * H, 1, SPEED_HIGH, 0.18]); q.push([0, -1, SPEED_HIGH, 0.15]);
    return q;
  }
  function labyrinth() {
    if (ctl.seq.length) {                         // timed manoeuvre (L_turn or realignment)
      const cur = ctl.seq[0];
      steerTo(cur[0]); drive(cur[1], cur[2]);
      if (st.t - ctl.labyT >= cur[3]) { ctl.seq.shift(); ctl.labyT = st.t; if (!ctl.seq.length && ctl.laby === 'turn') { ctl.leg++; ctl.laby = 'drive'; st.arrow = null; } }
      return;
    }
    const corr = corridorError();
    if (st.emergency) {
      if (corr !== 'straight') {
        log('INFO', 'LABY', `mur proche mais robot désaxé (${corr}) → recul de réalignement`);
        ctl.seq = [[corr === 'left' ? -STEER_SOFT_DEG : STEER_SOFT_DEG, -1, SPEED_TURNING_PCT, 0.5], [0, -1, SPEED_TURNING_PCT, 0.6]]; ctl.labyT = st.t;
      } else {
        const w = facingWall();
        stop(); steerTo(0);
        log('WARNING', 'CTRL', '⚠ OBSTACLE détecté — arrêt d\'urgence');
        if (w && w.arrow) {
          st.arrow = { dir: w.arrow, wall: w };
          log('INFO', 'CAM', `flèche détectée : ${w.arrow === 'left' ? 'GAUCHE' : 'DROITE'} (approxPolyDP, 7 sommets)`);
          ctl.laby = 'turn'; ctl.seq = [[0, 0, 0, 0.6], ...L_turnSeq(w.arrow)]; ctl.labyT = st.t;
        } else { ctl.laby = 'end'; }
      }
      return;
    }
    if (corr === 'right') { steerTo(-STEER_SOFT_DEG); drive(1, SPEED_TURNING_PCT); }
    else if (corr === 'left') { steerTo(STEER_SOFT_DEG); drive(1, SPEED_TURNING_PCT); }
    else { steerTo(0); drive(1, SPEED_TURNING_PCT); }
  }
  function facingWall() {
    const c = Math.cos(st.th), s = Math.sin(st.th), ox = st.x + c * US_FWD, oy = st.y + s * US_FWD;
    let best = null, bt = Infinity;
    for (const w of course.walls) { const t = raySeg(ox, oy, c, s, w.ax, w.ay, w.bx, w.by); if (t < bt) { bt = t; best = w; } }
    return best;
  }

  /* one control tick (CTRL_INTERVAL) */
  function control() {
    const cp = camPose(st);
    readUS();
    st.cam = null;
    const s = st.step;
    if (s === 'Line following' || s === 'Obstacles') {
      st.emergency = st.distMm < OBSTACLE_MM;
      if (readBlue(cp) && ctl.avoid === 'idle' && st.stepT > 1) {
        const next = s === 'Line following' ? 'Calibration Obstacles' : 'Calibration Ligne Rouge';
        log('WARNING', 'CV', `BALISE_DETECTEE: Masse bleue en bas (${st.blue}px) -> Interception ${s === 'Line following' ? 'Suivi Ligne IR' : 'Obstacles'}`);
        setStep(next);
        log('INFO', 'SYS', next === 'Calibration Obstacles' ? 'INIT_CALIBRATION: OBSTACLES -> Réinitialisation odométrie & capteurs' : 'INIT_CALIBRATION: LIGNE_ROUGE -> Inclinaison caméra basse (60deg)');
        stop(); steerTo(0);
        return;
      }
      if (s === 'Obstacles' && (ctl.avoid !== 'idle' || st.emergency)) {
        if (ctl.avoid === 'idle') { stop(); steerTo(0); log('WARNING', 'CTRL', `⚠ OBSTACLE détecté à ${st.distMm} mm — arrêt d'urgence`); ctl.avoid = 'scan_left'; ctl.avoidT = st.t + 0.4; ctl.avoidWait = true; }
        if (st.t < ctl.avoidT) { stop(); return; }
        avoid(); return;
      }
      if (st.emergency) { stop(); steerTo(0); return; }
      irFollow();
    } else if (s === 'Calibration Obstacles') {
      steerTo(0); drive(1, 20);
      if (st.stepT >= 1.5) { stop(); log('INFO', 'SYS', "CALIBRATION_OK: OBSTACLES -> Passage automatique à 'Obstacles'"); setStep('Obstacles'); }
    } else if (s === 'Calibration Ligne Rouge') {
      stop(); steerTo(0); st.camAngle = 60;
      if (st.stepT >= 0.6) { log('INFO', 'SYS', "CALIBRATION_OK: LIGNE_ROUGE -> Passage automatique à 'Camera Line'"); setStep('Camera Line'); ctl.smoothed = 0; }
    } else if (s === 'Camera Line') {
      st.emergency = st.distMm < OBSTACLE_MM;
      if (readBlue(cp) && st.stepT > 1) {
        log('WARNING', 'CV', `BALISE_DETECTEE: Masse bleue en bas (${st.blue}px) -> Interception Camera Line`);
        setStep('Calibration Labyrinthe'); log('INFO', 'SYS', 'INIT_CALIBRATION: LABYRINTHE -> Alignement roues & caméra'); stop(); return;
      }
      cameraLine(cp);
    } else if (s === 'Calibration Labyrinthe') {
      if (st.stepT < 0.3) { stop(); steerTo(-20); }
      else if (st.stepT < 0.8) { steerTo(-20); drive(1, 20); }
      else if (st.stepT < 1.1) { stop(); steerTo(0); st.camAngle = 110; }
      else { log('INFO', 'SYS', "CALIBRATION_OK: LABYRINTHE -> Passage automatique à 'Labyrinthe'"); setStep('Labyrinthe'); ctl.leg = 0; }
    } else if (s === 'Labyrinthe') {
      st.emergency = st.distMm < LABY_MM;
      const f = course.finish;
      if (inRect(f, st.x + Math.cos(st.th) * 1.2, st.y + Math.sin(st.th) * 1.2)) {
        stop(); steerTo(0); setStep('Mission terminée'); st.done = true;
        log('INFO', 'SYS', 'Ligne d\'arrivée franchie — mission terminée ✓');
        return;
      }
      labyrinth();
    } else { stop(); steerTo(0); }
    // turn signals / hazard lights (thread_LED)
    st.leds = st.emergency || ctl.maneuver || ctl.avoid.startsWith('scan') ? 'hazard' : st.steerCmd > 8 ? 'left' : st.steerCmd < -8 ? 'right' : 'off';
  }

  let acc = 0;
  function step(dt) {
    acc += dt;
    while (acc >= PHYS_DT) {
      acc -= PHYS_DT;
      const tickBefore = Math.floor(st.t / CTRL_DT + 1e-9);
      st.t += PHYS_DT; st.stepT += PHYS_DT;
      if (Math.floor(st.t / CTRL_DT + 1e-9) !== tickBefore) control();
      // actuators: servo slew, motor lag
      const ds = st.steerCmd - st.steer, rate = 450 * PHYS_DT;
      st.steer += Math.max(-rate, Math.min(rate, ds));
      const vt = st.dir * st.speedCmd * SPEED_K;
      st.v += (vt - st.v) * Math.min(1, PHYS_DT / 0.09);
      const delta = (st.steer * STEER_K * Math.PI) / 180;
      st.x += Math.cos(st.th) * st.v * PHYS_DT; st.y += Math.sin(st.th) * st.v * PHYS_DT;
      st.th = wrap(st.th + (st.v / WHEELBASE) * Math.tan(delta) * PHYS_DT);
      st.odo += Math.abs(st.v) * PHYS_DT;
    }
  }
  reset();
  return { st, step, reset, course };
}
