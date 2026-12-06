// App exercise loop: TUCK HOLLOW HOLD (app id "hollow"). Seamless LOOP s, last frame == first:
//   0.0-0.6 hook-lying -> flatten the lower back (posterior tilt) · 0.6-1.3 knees up to tabletop
//   1.3-2.0 curl into the tuck (shoulder blades just off, chin tucked, arms long and hovering)
//   2.0-5.0 hold with slow breathing (in / out / in, ribs down, lower back never lifts) · 5.0-5.6 lower head, shoulders, arms
//   5.6-6.2 feet back down (= t0).
// Reference: app/ex-ref/hollow/REF.md (Calixpert tuck hollow, Hinge Health set-up, Power Monkey cues).
// Motion model: joint drivers per keyframe (ppt, hip, knee, curl, shoulder, neck), interpolated with smooth easing,
// then grounded every frame with rig.groundPose + CLOTH_LIFT (measure() reads the body; the joggers/skin must rest ON
// the mat, not in it). Hook-lying hip angle is solved so the soles and the back are on the floor at the same time.
// Camera: side profile, head to screen right, ~11 deg toward the feet, ~20 deg above the mat; fixed.
// Render through the frame scene (t-shot only runs 1.6 s):
//   node render.mjs --scene ex-hollow --stills 0,1.3,3 --out out/ex-hollow/r1
//   bash out/ex-encode.sh hollow 6.2 3.0
// Debug: &t=<s> fixed loop time · &yaw= &cy= &d= &ty= &tz= camera overrides · &lift=<m> cloth lift · &noshadow=1
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

export const LOOP = 6.2;
const D = Math.PI / 180, LY = -Math.PI / 2;
// contact offsets, checked two ways: eye-level close-ups (out/ex-hollow/low.sh) and &meshlow=1 (exact lowest skinned
// vertex per 10 cm band). For this lying pose measure() matches the rendered skin/joggers/shoes to ~1 mm, so the body
// only needs a small lift to sit ON the mat (no z-fight, no sinking): skin/joggers +5 mm, shoe soles +2 mm.
let CLOTH_LIFT = 0.005, FOOT_DROP = 0.003;
let FOOT_PF = 1.1, ARM_AD = -0.15, HIP_Z = -0.1; // toes softly pointed off the floor, arms in by the sides, knees and feet together
let S_REST = 0, S_HOV = 0, SP = 0.25, CH = 0.85, NK = 1.0, SHM = 1.15; // curl split lumbar/thoracic (mostly thoracic: only the shoulder blades lift), neck, arm gains (tuned vs Calixpert side frames)
let THREE, r, scene, cam, rig, kit, Q, KF, matTop, SH = {}, CZ = 0;

const sm = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
const low = (m, js, key = 'y') => Math.min(...js.map((j) => m[key][j]));
const TRUNK = ['hips', 'spine', 'chest', 'neck', 'head'];
const FEET = ['ankleL', 'ankleR'];
const bisect = (f, lo, hi, it = 24) => {
  let flo = f(lo);
  for (let i = 0; i < it; i++) { const m = (lo + hi) / 2, fm = f(m); if ((fm > 0) === (flo > 0)) { lo = m; flo = fm; } else hi = m; }
  return (lo + hi) / 2;
};

// drivers (degrees): ppt pelvis posterior tilt, hip = thigh flexion from the floor line, knee flexion, curl = upper trunk
// lift, sh = shoulder flexion relative to the trunk (0 = arms along the body), neck flexion, foot 0 = sole flat on floor
// (follows the shin) .. 1 = relaxed ankle, arm = 0 arms resting on the mat .. 1 arms hovering
function mk(d) {
  const ppt = d.ppt * D, hf = d.hip * D, k = d.knee * D, c = d.curl * D, s = d.sh * D * SHM, n = d.neck * D;
  const flat = Math.PI / 2 + hf - k; // sole parallel to the floor: root + hips + hipL + knee + ankle = 0 about x
  const an = lerp(flat, FOOT_PF, d.foot); // off the floor: toes softly pointed along the shin (ref)
  const AB = lerp(0.06, ARM_AD, d.arm), s0 = S_REST * (1 - d.arm) + S_HOV * d.arm; // arms: resting on the mat .. long and hovering
  return {
    root: { rx: LY, z: rig.LYING_Z },
    hips: [-ppt, 0, 0], spine: [ppt * 0.9 + c * SP, 0, 0], chest: [c * CH, 0, 0],
    neck: [n * NK * 0.7, 0, 0], head: [n * NK * 0.3, 0, 0],
    shoulderL: [s0 - s, 0, AB], shoulderR: [s0 - s, 0, -AB], elbowL: [-0.04, 0, 0], elbowR: [-0.04, 0, 0],
    wristL: [0.04, 0, 0], wristR: [0.04, 0, 0],
    // knees and feet together: a touch of adduction
    hipL: [-(hf - ppt), 0, HIP_Z], hipR: [-(hf - ppt), 0, -HIP_Z], kneeL: [k, 0, 0], kneeR: [k, 0, 0],
    ankleL: [an, 0, -HIP_Z], ankleR: [an, 0, HIP_Z],
    handL: [0.1, 0.08, 0.06], handR: [0.1, 0.08, 0.06],
  };
}

function buildKeys() {
  const K0 = 98;
  // hook-lying: knee fixed, hip solved so the soles and the back are both on the floor
  // arms on the mat: shoulder extension so the backs of the elbows / wrists touch the floor plane (+4 mm)
  const base = { ppt: 2, hip: 45, knee: K0, curl: 0, sh: 0, neck: 0, foot: 0, arm: 0 };
  S_REST = bisect((x) => { S_REST = x; const m = rig.measure(mk(base)); return low(m, ['elbowL', 'wristL']) - low(m, TRUNK) - 0.004; }, -0.6, 0.9);
  S_HOV = S_REST;
  const solveHip = (ppt) => bisect((h) => { const m = rig.measure(mk({ ppt, hip: h, knee: K0, curl: 0, sh: 0, neck: 0, foot: 0, arm: 0 })); return low(m, FEET) + FOOT_DROP - low(m, TRUNK); }, 20, 80);
  const h0 = solveHip(2), h1 = solveHip(10);
  const hk = (o) => ({ ppt: 10, hip: 90, knee: 90, curl: 0, sh: 0, neck: 0, foot: 1, arm: 0, ...o });
  // the arm "sh" at rest is solved so the backs of the arms lie on the mat (rest pose arms are ~13 deg out)
  KF = [
    [0.0, hk({ ppt: 2, hip: h0, knee: K0, foot: 0 })],
    [0.6, hk({ ppt: 10, hip: h1, knee: K0, foot: 0 })],
    [1.3, hk({ ppt: 10, hip: 90, foot: 1 })],
    [2.0, hk({ ppt: 12, hip: 100, knee: 95, curl: 25, sh: 25, neck: 25, arm: 1 })],
    [3.0, hk({ ppt: 12, hip: 100, knee: 95, curl: 24, sh: 25, neck: 25, arm: 1 })],
    [4.0, hk({ ppt: 13, hip: 101, knee: 95, curl: 26.5, sh: 26, neck: 25, arm: 1 })],
    [5.0, hk({ ppt: 12, hip: 100, knee: 95, curl: 24, sh: 25, neck: 25, arm: 1 })],
    [5.6, hk({ ppt: 10, hip: 95, knee: 92, arm: 0 })],
    [LOOP, hk({ ppt: 2, hip: h0, knee: K0, foot: 0 })],
  ];
  console.warn('[hollow] arm rest', (S_REST / D).toFixed(1), 'hook-lying hip', h0.toFixed(1), 'flattened', h1.toFixed(1));
}

function driversAt(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  let i = 0; while (i < KF.length - 2 && KF[i + 1][0] <= t) i++;
  const [ta, a] = KF[i], [tb, b] = KF[i + 1], k = sm((t - ta) / (tb - ta));
  const o = {}; for (const key in a) o[key] = a[key] + (b[key] - a[key]) * k;
  // feet: plantar flex only once they are off the floor, back to flat just before they touch down
  return o;
}

function poseAt(t) {
  // grounding: lowest skin/jogger point at +CLOTH_LIFT, shoes at +CLOTH_LIFT-FOOT_DROP (whichever is lower decides)
  const p = mk(driversAt(t)), m = rig.measure(p);
  const body = Math.min(...Object.keys(m.y).filter((j) => !/ankle/.test(j)).map((j) => m.y[j]));
  p.root.y = Math.max(-body + CLOTH_LIFT, -low(m, FEET) + CLOTH_LIFT - FOOT_DROP);
  return p;
}

function blobTex() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(2,6,20,0.9)'); gr.addColorStop(0.5, 'rgba(2,6,20,0.55)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}
function blob(tex) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); return m;
}
const V = () => new THREE.Vector3();
const W = (j) => rig.bones[j].getWorldPosition(V());

function placeShadows() {
  const fy = matTop + 0.002, base = matTop + CLOTH_LIFT;
  const set = (m, x, z, sx, sz, a) => { m.position.set(x, fy, z); m.scale.set(sx, sz, 1); m.material.opacity = clamp(a); m.visible = a > 0.01; };
  const hips = W('hips'), spine = W('spine'), chest = W('chest'), neck = W('neck'), head = W('head');
  // pelvis + lumbar: always on the mat
  set(SH.pelvis, 0, (hips.z + spine.z) / 2 - 0.02, 0.44, 0.5, 1);
  // upper back / shoulder blades and head: fade as they lift
  const hc = chest.y - base - 0.09; // chest bone sits ~9-10 cm above the mat when lying flat
  set(SH.back, 0, (chest.z + neck.z) / 2, 0.5, 0.46, 0.95 * (1 - clamp(hc / 0.08)));
  const hh = head.y - base - 0.09;
  set(SH.head, 0, head.z - 0.04, 0.2, 0.24, 0.75 * (1 - clamp(hh / 0.1)));
  for (const S of ['L', 'R']) {
    const a = W('ankle' + S), kn = W('knee' + S), wr = W('wrist' + S), el = W('elbow' + S);
    const fh = a.y - base - 0.07; // ankle ~7 cm above the sole when the foot is flat
    set(SH['foot' + S], a.x, a.z + 0.05, 0.2 + fh * 0.4, 0.38 + fh * 0.4, 1 * (1 - clamp(fh / 0.35)) + 0.12);
    const hand = { x: (wr.x * 2 + el.x) / 3, y: (wr.y * 2 + el.y) / 3 - base, z: (wr.z * 2 + el.z) / 3 };
    set(SH['arm' + S], hand.x, hand.z, 0.12 + hand.y * 0.5, 0.42 + hand.y * 0.5, 0.75 * (1 - clamp(hand.y / 0.25)) + 0.1);
    void kn;
  }
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    if (Q.get('lift')) CLOTH_LIFT = parseFloat(Q.get('lift')); if (Q.get('fd')) FOOT_DROP = parseFloat(Q.get('fd'));
    for (const [k, f] of [['pf', (x) => { FOOT_PF = x; }], ['ad', (x) => { ARM_AD = x; }], ['hz', (x) => { HIP_Z = x; }]]) if (Q.get(k)) f(parseFloat(Q.get(k)));
    if (Q.get('nk')) NK = parseFloat(Q.get('nk')); if (Q.get('shm')) SHM = parseFloat(Q.get('shm')); if (Q.get('sp')) SP = parseFloat(Q.get('sp')); if (Q.get('ch')) CH = parseFloat(Q.get('ch'));
    // app background: navy with one soft blue radial glow behind the subject (same as the other moves)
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
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.8, l: 1.86, color: '#2B3A63' });
    scene.add(mat); matTop = mat.userData.top;
    rig.group.position.y = matTop;
    buildKeys();
    // centre the mat (and the framing) on the hook-lying body
    const m0 = rig.measure(poseAt(0));
    const zH = Math.min(...Object.values(m0.z)), zF = Math.max(...Object.values(m0.zMax));
    CZ = (zH + zF) / 2; mat.position.z = CZ;
    if (!Q.get('noshadow')) { const tex = blobTex(); for (const n of ['pelvis', 'back', 'head', 'footL', 'footR', 'armL', 'armR']) SH[n] = blob(tex); }
    console.warn('[hollow] body z span', zH.toFixed(3), zF.toFixed(3));
    if (Q.get('track')) { const o = []; for (let t = 0; t <= LOOP + 1e-6; t += 0.1) { const p = poseAt(t), m = rig.measure(p); o.push(t.toFixed(1) + ':' + (p.root.y * 1000).toFixed(1) + '/' + ((low(m, FEET) - matTop * 0) * 1000).toFixed(0) + '/' + (((m.z.ankleL + m.zMax.ankleL) / 2) * 1000).toFixed(0)); } console.warn('[hollow] track rootY(mm)/feetY/feetZ ' + o.join(' ')); }
    if (Q.get('report')) for (const t of [0, 0.6, 1.3, 2, 3, 4, 5, 5.6]) this.report(t);
    kit.prewarm(r, cam);
  },
  report(t) {
    const p = poseAt(t); rig.setPose(p); rig.group.updateMatrixWorld(true);
    const m = rig.measure(p); rig.setPose(p); rig.group.updateMatrixWorld(true);
    const a = (P, Qp) => Math.atan2(Qp.y - P.y, Math.abs(Qp.z - P.z)) / D;
    const hp = W('hipL'), kn = W('kneeL'), an = W('ankleL'), sh = W('shoulderL'), wr = W('wristL'), hd = W('head'), ch = W('chest');
    console.warn(`[hollow] t=${t} thighFromFloor=${a(hp, kn).toFixed(1)} shinFromFloor=${(Math.atan2(kn.y - an.y, kn.z - an.z) / D).toFixed(1)} trunkUp=${a(hp, sh).toFixed(1)} shY=${(m.y.shoulderL).toFixed(3)} neckY=${m.y.neck.toFixed(3)} armFromFloor=${(Math.atan2(sh.y - wr.y, wr.z - sh.z) / D).toFixed(1)} handAboveMat=${(m.y.wristL - matTop).toFixed(3)} feetY=${(low(m, FEET)).toFixed(3)} trunkY=${low(m, TRUNK).toFixed(3)} hipsY=${m.y.hips.toFixed(3)} chestY=${m.y.chest.toFixed(3)} headY=${m.y.head.toFixed(3)} ankZ=${an.z.toFixed(3)} hipsZ=${W('hips').z.toFixed(3)} chestZ=${ch.z.toFixed(3)} headZ=${hd.z.toFixed(3)}`);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt + parseFloat(Q.get('off') || '0');
    rig.setPose(poseAt(t));
    kit.update();
    rig.group.updateMatrixWorld(true);
    if (SH.pelvis) placeShadows();
    if (Q.get('meshlow')) { // debug: exact lowest rendered vertex (skinned) above the mat top, per z band (head .. feet)
      const v = V(), bands = {};
      rig.group.traverse((o) => {
        if (!o.isMesh || !o.geometry?.attributes?.position || o.material?.side === THREE.BackSide) return;
        const n = o.geometry.attributes.position.count;
        for (let i = 0; i < n; i++) {
          o.getVertexPosition ? o.getVertexPosition(i, v) : v.fromBufferAttribute(o.geometry.attributes.position, i);
          o.localToWorld(v);
          const b = (o.isSkinnedMesh ? 'skin' : 'rigid') + ':' + Math.round(v.z * 10) / 10;
          if (bands[b] == null || v.y < bands[b]) bands[b] = v.y;
        }
      });
      console.warn('[hollow] meshlow t=' + t + ' ' + Object.entries(bands).sort().map(([k, y]) => k + '=' + ((y - matTop) * 100).toFixed(1)).join(' '));
    }
    const yaw = parseFloat(Q.get('yaw') || String(Math.PI / 2 - 0.2)), d = parseFloat(Q.get('d') || '6.5');
    const ty = parseFloat(Q.get('ty') || '0.28'), tz = parseFloat(Q.get('tz') || String(CZ)), cy = parseFloat(Q.get('cy') || '2.6');
    cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
