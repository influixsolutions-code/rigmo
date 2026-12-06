// App exercise loop: GLUTE BRIDGE (app id "bridge"). Seamless loop = 2 reps of REP s each:
//   up (sine ease) -> squeeze hold at the top -> slow lowering -> light touch at the bottom (no bounce) -> next rep.
// Form from the NASM / Squat University side-view clips (see app/ex-ref/bridge/REF.md):
//   bottom: back flat, hips ~45 flex, knees ~95-100, soles flat hip-width, arms on the floor ~20 deg out, palms down;
//   top: shoulder-hip-knee one straight line (hip 0, no over-arch), shins ~vertical, upper back + head + feet + arms on the floor.
// Motion model: trunk incline g (0 -> top) drives everything; for every g the hip / knee angles are solved (Newton) so the
// soles stay flat ON the floor at a FIXED distance from the shoulder blades, then the pose is grounded and slid so the feet
// never move. Solved once in init into a table, interpolated per frame (pure function of t, no randomness).
// Camera: side view, head to screen right, ~11 deg toward the foot end, slightly above hip height; fixed.
// Render through the frame scene (t-shot only runs 1.6 s):
//   node render.mjs --scene ex-bridge --stills 0,0.5,1 --out out/ex-bridge/s1
//   node render.mjs --scene ex-bridge --from 0 --to 5.4 --out out/ex-bridge/loop.mp4
// Debug: &t=<s> fixed loop time · &g=<0..1> fixed lift fraction · &yaw= &cy= &d= &ty= &tz= camera overrides
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

// per rep: up 1.0 s, hold 0.5 s, down 1.1 s, bottom touch 0.1 s
const UP = 1.0, HOLD = 0.5, DOWN = 1.1, TOUCH = 0.1, REP = UP + HOLD + DOWN + TOUCH, LOOP = 2 * REP;
const N = 48; // table samples over the lift
let THREE, r, scene, cam, rig, kit, Q, TAB, GTOP;

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const LY = -Math.PI / 2;
const TRUNK = ['hips', 'spine', 'chest', 'neck', 'head', 'hipL', 'hipR'];
const FEET = ['ankleL', 'ankleR'];
const low = (m, js, key = 'y') => Math.min(...js.map((j) => m[key][j]));
const feetZ = (m) => (m.zMax.ankleL + m.z.ankleL) / 2;
let ARM_AB = 0.5; // arm abduction (rad) ~29 deg: arms angled out on the floor (ref ~30)
let WR_X = 0.06, WR_Y = -1.2; // far (R) hand: extra wrist twist so its palm presses the mat like the near one
let ARM_Y = 1.3; // arm twist about its long axis so the palms lie flat, face down

// raw pose from the drivers: g = trunk incline (rad), h = hip angle (neg = flexion), k = knee flexion, s = shoulder (arm on floor)
function mk(g, h, k, s) {
  const an = -(LY - g) - h - k; // sole flat: root + hip + knee + ankle = 0 about x
  return {
    root: { rx: LY - g, z: rig.LYING_Z },
    // pelvis: light posterior tilt (ribs down) throughout; head stays flat on the floor (neck/head undo the trunk incline)
    hips: [-0.04, 0, 0], neck: [g * 0.78 + 0.05, 0, 0], head: [g * 0.22 - 0.02, 0, 0],
    shoulderL: [s, ARM_Y, ARM_AB], shoulderR: [s, -ARM_Y, -ARM_AB], elbowL: [-0.06, 0, 0], elbowR: [-0.06, 0, 0],
    wristL: [0.06, 0, 0], wristR: [WR_X, WR_Y, 0],
    hipL: [h, 0, 0.06], hipR: [h, 0, -0.06], kneeL: [k, 0, 0], kneeR: [k, 0, 0],
    ankleL: [an, 0, -0.06], ankleR: [an, 0, 0.06],
    handL: [0.12, 0.1, 0.08], handR: [0.12, 0.1, 0.08],
  };
}

function buildTable() {
  // bottom pose: hip flex ~47 deg, knee ~100 deg; s solved so the arms lie on the floor
  const H0 = -0.82, K0 = parseFloat(Q.get("k0") || "2.08");
  const solveS = (g, h, k, s0) => { // arm extension so forearm/hand touch the floor plane
    let lo = -0.6, hi = 1.4;
    const f = (s) => { const m = rig.measure(mk(g, h, k, s)); return low(m, ['elbowL', 'wristL']) - low(m, TRUNK) - 0.004; };
    let flo = f(lo);
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
    return (lo + hi) / 2;
  };
  // bottom: both feet and back on the floor -> solve h with k fixed (only y constraint), reference distance dz
  const resY = (g, h, k) => { const m = rig.measure(mk(g, h, k, 0.3)); return low(m, FEET) - low(m, TRUNK); };
  let lo = -1.3, hi = -0.3, flo = resY(0, lo, K0);
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2, fm = resY(0, mid, K0); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
  const h0 = (lo + hi) / 2;
  const m0 = rig.measure(mk(0, h0, K0, 0.3));
  const DZ = feetZ(m0) - low(m0, ['chest'], 'z');
  console.warn('[bridge] bottom h', (h0 * 57.3).toFixed(1), 'k', (K0 * 57.3).toFixed(1), 'dz', DZ.toFixed(3));
  // residuals for g > 0: feet on the floor and at DZ from the shoulder blades
  const res = (g, h, k) => {
    const m = rig.measure(mk(g, h, k, 0.3));
    return [low(m, FEET) - low(m, ['spine', 'chest', 'neck', 'head']), feetZ(m) - low(m, ['chest'], 'z') - DZ];
  };
  const newton = (g, h, k) => {
    for (let it = 0; it < 12; it++) {
      const r0 = res(g, h, k); if (Math.abs(r0[0]) < 2e-4 && Math.abs(r0[1]) < 2e-4) break;
      const e = 1e-3, rh = res(g, h + e, k), rk = res(g, h, k + e);
      const a = (rh[0] - r0[0]) / e, b = (rk[0] - r0[0]) / e, c = (rh[1] - r0[1]) / e, d = (rk[1] - r0[1]) / e;
      const det = a * d - b * c; if (Math.abs(det) < 1e-9) break;
      h -= (d * r0[0] - b * r0[1]) / det; k -= (-c * r0[0] + a * r0[1]) / det;
    }
    return [h, k];
  };
  // top: hip straight (h = 0) -> find g by marching until h crosses 0 (+ small allowance, never past 0 = no over-arch)
  const rows = [];
  let h = h0, k = K0, g = 0;
  const step = 0.012;
  const raw = [];
  while (g < 1.0) {
    let hk;
    if (g === 0) hk = [h0, K0];
    else { hk = newton(g, h, k); }
    [h, k] = hk;
    raw.push([g, h, k]);
    if (h >= 0) break;
    g += step;
  }
  // interpolate exact g where h = 0
  const A = raw[raw.length - 2], B = raw[raw.length - 1];
  const f = A[1] / (A[1] - B[1]);
  GTOP = A[0] + (B[0] - A[0]) * f;
  const hkTop = newton(GTOP, 0, A[2] + (B[2] - A[2]) * f);
  // resample to N rows uniform in g (Newton from the nearest raw row), add arm solve + grounding + feet fixed
  let feet0 = null;
  for (let i = 0; i <= N; i++) {
    const gi = GTOP * i / N;
    let hi2, ki;
    if (i === 0) { hi2 = h0; ki = K0; }
    else if (i === N) { [hi2, ki] = hkTop; }
    else {
      let j = 0; while (j < raw.length - 1 && raw[j + 1][0] <= gi) j++;
      [hi2, ki] = newton(gi, raw[j][1], raw[j][2]);
    }
    const s = solveS(gi, hi2, ki);
    const p = rig.groundPose(mk(gi, hi2, ki, s));
    const m = rig.measure(p);
    if (feet0 == null) feet0 = feetZ(m);
    p.root.z += feet0 - feetZ(m);
    rows.push({ g: gi, h: hi2, k: ki, s, ry: p.root.y, rz: p.root.z });
  }
  TAB = rows;
  // report angles: hip, knee, shin from vertical (world), trunk incline, ankle
  const V = THREE.Vector3;
  for (const i of [0, Math.round(N * 0.3), Math.round(N * 0.65), N]) {
    const q = rows[i]; rig.setPose(poseFromRow(q));
    const kn = rig.bones.kneeL.getWorldPosition(new V()), an = rig.bones.ankleL.getWorldPosition(new V()), hp = rig.bones.hipL.getWorldPosition(new V()), sh = rig.bones.shoulderL.getWorldPosition(new V());
    const shin = Math.atan2(kn.z - an.z, kn.y - an.y) * 57.3;
    const thigh = Math.atan2(kn.y - hp.y, kn.z - hp.z) * 57.3, trunk = Math.atan2(hp.y - sh.y, hp.z - sh.z) * 57.3;
    const m = rig.measure(poseFromRow(q));
    console.warn(`[bridge] g=${(q.g * 57.3).toFixed(1)} hipflex=${(-q.h * 57.3).toFixed(1)} knee=${(q.k * 57.3).toFixed(1)} shinFromVert=${shin.toFixed(1)} trunkLine=${trunk.toFixed(1)} thighLine=${thigh.toFixed(1)} arm=${(q.s * 57.3).toFixed(1)} feetY=${low(m, FEET).toFixed(3)} trunkY=${low(m, ['spine', 'chest', 'neck', 'head']).toFixed(3)} armY=${low(m, ['wristL', 'elbowL']).toFixed(3)} feetZ=${feetZ(m).toFixed(3)} chestZ=${low(m, ['chest'], 'z').toFixed(3)}`);
  }
}

function poseFromRow(q) {
  const p = mk(q.g, q.h, q.k, q.s);
  p.root.y = q.ry; p.root.z = q.rz;
  return p;
}
function rowAt(u) { // u = lift fraction 0..1 (uniform in g)
  const x = clamp(u) * N, i = Math.min(N - 1, Math.floor(x)), f = x - i, a = TAB[i], b = TAB[i + 1];
  const o = {}; for (const k of ['g', 'h', 'k', 's', 'ry', 'rz']) o[k] = a[k] + (b[k] - a[k]) * f;
  return o;
}
// loop time -> lift fraction
function liftAt(t) {
  t = ((t % LOOP) + LOOP) % LOOP; const u = t % REP;
  if (u < UP) return sine(u / UP);
  if (u < UP + HOLD) return 1;
  if (u < UP + HOLD + DOWN) return 1 - sine((u - UP - HOLD) / DOWN);
  return 0;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search); if (Q.get('wr')) WR_X = parseFloat(Q.get('wr')); if (Q.get('wry')) WR_Y = parseFloat(Q.get('wry')); if (Q.get('ay')) ARM_Y = parseFloat(Q.get('ay')); if (Q.get('ab')) ARM_AB = parseFloat(Q.get('ab'));
    // app background: navy with one soft blue radial glow behind the subject
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 50%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    // camera on +x (head to screen right): key light from the camera side, rim from behind
    kit.key.position.set(2.5, 3.1, 3.1); kit.rim.position.set(-3.4, 1.3, -1.6);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 1.05, l: 2.0, color: '#2B3A63' });
    scene.add(mat);
    rig.group.position.y = mat.userData.top;
    buildTable();
    // centre the mat under the body (head .. feet) and remember the framing centre
    const m0 = rig.measure(poseFromRow(TAB[0]));
    const zH = Math.min(...Object.values(m0.z)), zF = Math.max(...Object.values(m0.zMax));
    mat.position.z = (zH + zF) / 2;
    this.cz = (zH + zF) / 2;
    console.warn('[bridge] body z span', zH.toFixed(3), zF.toFixed(3), 'GTOP deg', (GTOP * 57.3).toFixed(1));
    kit.prewarm(r, cam);
    // optional handles for host scenes (reel07): rig / scene / renderer; frame() calls this.camHook(cam) before rendering if set
    this.rig = rig; this.scene = scene; this.renderer = r; this.kit = kit;
  },
  frame(lt) {
    const u = Q.get('g') != null ? parseFloat(Q.get('g')) : liftAt(Q.get('t') != null ? parseFloat(Q.get('t')) : lt);
    rig.setPose(poseFromRow(rowAt(u)));
    kit.update();
    const cz = this.cz || 0;
    const yaw = parseFloat(Q.get('yaw') || String(Math.PI / 2 - 0.2)), d = parseFloat(Q.get('d') || '6.0');
    const ty = parseFloat(Q.get('ty') || '0.3'), tz = parseFloat(Q.get('tz') || String(cz)), cy = parseFloat(Q.get('cy') || '1.25');
    cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
    if (this.camHook) this.camHook(cam);
    r.render(scene, cam);
  },
};
