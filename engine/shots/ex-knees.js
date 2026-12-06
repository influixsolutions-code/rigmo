// App exercise loop: knee push-up ("knees"). 2 reps x 2.5 s = 5 s seamless loop (frame(5) == frame(0)).
// Render (scene wrapper scenes/ex-knees.js, because t-shot only runs 1.6 s):
//   node render.mjs --scene ex-knees --stills 0,0.6,1.2,1.9 --out out/ex-knees/s1
//   node render.mjs --scene ex-knees --from 0 --to 5 --out out/ex-knees/loop.mp4
// Frame is 1080x1920; the app master is the centre 1080x1350 (4:5) crop -> keep the body in the centre band.
// Reference (UW Husky Orthopaedics, NASM, Mayo): knees on the mat, shins lifted, one straight line knee-hip-shoulder-head,
// trunk ~36 deg above the floor at the top, ~9 deg at the bottom (chest ~4 cm above the floor), elbows back ~45 deg.
// Pose: trunk / legs / neck via setPose (radians); arms by a 2-bone IK on the bones in world space, so the palms stay
// planted on the mat (no sliding) and the knees stay on one spot (root re-solved every frame from the measured knee).
// Debug query: &yaw=..&d=..&cy=..&ty=..&p=<0..1 fixed depth>
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

let THREE, r, scene, cam, rig, kit, Q, matTop = 0;
let QARM = null, UA = 0.29, FA = 0.255, TOP = 0, BOT = 0, HAND = null, KNEE_Z = 0;
const D2R = Math.PI / 180;
const KNEE_LIFT = 0.024;
const BOT_MIN = 4 * Math.PI / 180, CHEST_GAP = 0.05, REP = 2.5, LOOP = 5.0;

// depth 0 = top (arms long), 1 = bottom (chest hovering). Tempo: 1.2 s down, 0.2 s pause, 0.8 s up, 0.3 s top.
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
function depth(t) {
  const u = ((t % REP) + REP) % REP;
  if (u < 1.2) return sine(u / 1.2);
  if (u < 1.4) return 1;
  if (u < 2.2) return 1 - sine((u - 1.4) / 0.8);
  return 0;
}

// trunk / legs pose for a trunk angle th (rad above the floor) and depth p
function basePose(th, p) {
  const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);
  const hipF = lerp(qn('hft', 0.04), 0.08, p);         // hip flex ~8 deg top, ~5 deg bottom: straight line, no pike, no sag
  const knee = lerp(80, 70, p) * D2R;        // shins lifted ~50 deg at the top, a bit higher at the bottom
  return {
    root: { rx: Math.PI / 2 - th },
    hips: [0, 0, 0], spine: [0.0, 0, 0], chest: [0.0, 0, 0],
    neck: [lerp(qn('nt', -0.5), qn('nb', -0.45), p), 0, 0], head: [lerp(qn('ht', -0.2), qn('hb', -0.15), p), 0, 0],  // neutral neck: gaze slightly ahead of the hands
    hipL: [-hipF, 0, 0.06], hipR: [-hipF, 0, -0.06],
    kneeL: [knee, 0, 0], kneeR: [knee, 0, 0],
    ankleL: [0.2, 0, -0.04], ankleR: [0.2, 0, 0.04],
    handL: [0.04, 0.03, 0.1], handR: [0.04, 0.03, 0.1],
  };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());

// sets the pose so the knees' lowest point sits on the floor (group y = 0) at z = KNEE_Z
function placePose(th, p) {
  const pose = basePose(th, p);
  const m = rig.measure(pose);
  const low = Math.min(m.y.kneeL, m.y.kneeR, m.y.hipL, m.y.hipR);
  rig.setPose(pose);
  const kz = (toGroup(wp('kneeL')).z + toGroup(wp('kneeR')).z) / 2;
  pose.root.y = -low + KNEE_LIFT; pose.root.z = KNEE_Z - kz;   // KNEE_LIFT: measure() samples the body, the joggers are ~2 cm thicker
  rig.setPose(pose);
  return pose;
}

// world quaternion from three axis vectors (columns)
function quatFromAxes(x, y, z) {
  const m = new THREE.Matrix4().makeBasis(x, y, z);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}

// 2-bone IK: shoulder -> elbow -> wrist onto target T (world), elbow pointing along pole; hand flat, fingers forward
function solveArm(S, T, pole, sx) {
  const sh = rig.bones['shoulder' + S], el = rig.bones['elbow' + S], wr = rig.bones['wrist' + S];
  const Sp = sh.getWorldPosition(V());
  const dv = T.clone().sub(Sp); let d = dv.length(); const u = dv.clone().divideScalar(d);
  d = Math.min(d, (UA + FA) * 0.9995);
  const a = (UA * UA - FA * FA + d * d) / (2 * d), h = Math.sqrt(Math.max(0, UA * UA - a * a));
  const pp = pole.clone().sub(u.clone().multiplyScalar(pole.dot(u))).normalize();
  const E = Sp.clone().add(u.clone().multiplyScalar(a)).add(pp.clone().multiplyScalar(h));
  // upper arm: local -y along the bone, the elbow bends towards local +z (setPose: elbow flex = -x rotation)
  const yU = Sp.clone().sub(E).normalize();
  let zU = pp.clone().negate(); zU.sub(yU.clone().multiplyScalar(zU.dot(yU))).normalize();
  const xU = new THREE.Vector3().crossVectors(yU, zU).normalize();
  // the shoulder bone's bind frame is world-aligned, the arm frame (elbow / wrist bind) is rotated ARM_BIND about z
  setWorldQuat(sh, quatFromAxes(xU, yU, zU).multiply(QARM[S].clone().invert()));
  const Tw = Sp.clone().add(u.clone().multiplyScalar(d));
  const yF = E.clone().sub(Tw).normalize();
  const zF = new THREE.Vector3().crossVectors(xU, yF).normalize();
  setWorldQuat(el, quatFromAxes(xU, yF, zF));
  // hand: back of the hand (local x*sx) up, fingers (local -y) forward and a little out
  const fwd = V(sx * 0.16, 0, 1).normalize();
  const xH = V(0, sx, 0), yH = fwd.clone().negate(), zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, d };
}

const WRIST_Y = 0.028;     // wrist joint height above the mat when the palm is flat
const POLE = (sx, p) => V(sx * POLE_X, lerp(0.15, 0.35, p), -1).normalize();
let POLE_X = 0.5; // elbows back ~45 deg to the torso

function armsFor(th, p) {
  const out = {};
  for (const [S, sx] of [['L', 1], ['R', -1]]) out[S] = solveArm(S, HAND[S], POLE(sx, p), sx);
  return out;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene();
    // app background: navy + one soft blue radial glow (screen-space texture)
    const cv = document.createElement('canvas'); cv.width = 540; cv.height = 960;
    const g = cv.getContext('2d'); g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, 540, 960);
    const gr = g.createRadialGradient(270, 420, 0, 270, 420, 420);
    gr.addColorStop(0, 'rgba(46,96,190,0.42)'); gr.addColorStop(0.5, 'rgba(30,70,160,0.16)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 540, 960);
    const bg = new THREE.CanvasTexture(cv); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg;
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 1.8, color: '#2B3A63' }); mat.position.z = 0.05; scene.add(mat);
    matTop = mat.userData.top; rig.group.position.y = matTop;
    rig.group.updateMatrixWorld(true);
    // arm segment lengths from the skeleton
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    KNEE_Z = -0.45;
    // top: trunk angle where the arms are straight (elbow ~4 deg) with the wrists under / just ahead of the shoulders
    const HFWD = 0.0, HOUT = 0.07;  // hands a little ahead of the shoulders (under them at the bottom) and wider
    const reach = (th) => {
      placePose(th, 0);
      const s = toGroup(wp('shoulderL'));
      return Math.hypot(s.y - WRIST_Y, HFWD, HOUT);
    };
    const need = (UA + FA) * 0.9993;   // elbow ~4 deg: soft lock at the top
    let lo = 15 * D2R, hi = 60 * D2R;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (reach(mid) < need) lo = mid; else hi = mid; }
    TOP = (lo + hi) / 2;
    placePose(TOP, 0);
    const sL = toGroup(wp('shoulderL')), sR = toGroup(wp('shoulderR'));
    const HZ = (sL.z + sR.z) / 2 + HFWD, HX = Math.abs(sL.x - sR.x) / 2 + HOUT;
    HAND = { L: rig.group.localToWorld(V(HX, WRIST_Y, HZ)), R: rig.group.localToWorld(V(-HX, WRIST_Y, HZ)) };
    // bottom: trunk angle where the lowest chest point hovers ~4 cm above the mat
    const chestLow = (th) => { const pose = placePose(th, 1); const m = rig.measure(pose); return Math.min(m.y.chest, m.y.neck, m.y.head); };
    lo = 0; hi = TOP;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (chestLow(mid) < CHEST_GAP) lo = mid; else hi = mid; }
    BOT = Math.max((lo + hi) / 2, BOT_MIN);
    console.warn('[knees] chest clearance at bottom', chestLow(BOT).toFixed(3));
    console.warn('[knees] top deg', (TOP / D2R).toFixed(1), 'bottom deg', (BOT / D2R).toFixed(1), 'UA', UA.toFixed(3), 'FA', FA.toFixed(3), 'hands', HX.toFixed(3), HZ.toFixed(3));
    cam.position.set(3, 0.6, 3); cam.lookAt(0, 0.3, 0);
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = ((lt % LOOP) + LOOP) % LOOP;
    if (Q.get('px')) POLE_X = parseFloat(Q.get('px'));
    const p = Q.get('p') != null ? parseFloat(Q.get('p')) : depth(t);
    const th = lerp(TOP, BOT, p);
    placePose(th, p);
    const arms = armsFor(th, p);
    kit.update();
    if (Q.get('rep')) {
      const el = (S) => { const s = wp('shoulder' + S), e = arms[S].E, w = wp('wrist' + S); return (180 - s.clone().sub(e).angleTo(w.clone().sub(e)) / D2R).toFixed(0); };
      const fl = (S) => { const s = wp('shoulder' + S), e = arms[S].E; return (Math.atan2(Math.abs(e.x - s.x), s.z - e.z) / D2R).toFixed(0); };
      console.warn('[rep] flare', fl('L'), fl('R'), 'elbowY', arms.L.E.y.toFixed(2), 'shY', wp('shoulderL').y.toFixed(2));
      console.warn('[rep]', t.toFixed(2), 'p', p.toFixed(2), 'trunk', (th / D2R).toFixed(1), 'elbowflex', el('L'), el('R'));
    }
    // camera: side-on, turned ~28 deg toward the head (NASM 3/4), low; fixed
    const yaw = parseFloat(Q.get('yaw') || (54 * D2R)), dist = parseFloat(Q.get('d') || '5.5');
    const ty = parseFloat(Q.get('ty') || '0.42'), cy = parseFloat(Q.get('cy') || '1.25'), tz = parseFloat(Q.get('tz') || '0.0');
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (Q.get('top')) { cam.position.set(0.001, 5.5, -0.1); cam.up.set(0, 0, 1); cam.lookAt(0, 0, -0.1); }
    else if (Q.get('side')) { cam.position.set(6.2, 0.3, 0.0); cam.lookAt(0, 0.3, 0.0); }
    r.render(scene, cam);
  },
};
