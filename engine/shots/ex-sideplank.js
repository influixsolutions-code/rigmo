// App exercise loop: SIDE PLANK ON THE KNEES (app id "sideplank"). 8.0 s seamless loop: left side, then right side, 4 s each;
// the clip starts mid-hold on the left side (T_OFF = 2 s) so frame 0 is a clean hold
// (frame(8) == frame(0)). Per side: down 0.2 s, lift 0.9 s, hold 2.0 s with 2 calm breaths, lower 0.65 s, down 0.25 s.
// The side switch is softened by a short partial dip toward the app background (max 60%, never an empty frame).
// Reference (app/ex-ref/sideplank/REF.md: CU Anschutz, CHA rehab): lying on the side, elbow under the shoulder, forearm flat
// pointing forward, knees bent ~90 and stacked with the feet behind, top hand on the hip; lift the hips until knee-hip-
// shoulder-head form one straight line ~20 deg above the mat; lower until the hip rests on the mat again.
// Motion model (pure function of t): the bottom knee/shin/shoe contact is pinned (root re-solved every frame from the
// measured contact). Drivers: aL = pelvis/thigh line angle above the mat, aT = trunk line angle. The bottom elbow is a fixed
// point on the mat and the forearm lies flat pointing forward; for every aL the trunk angle aT is solved so the shoulder
// stays exactly one upper-arm length from that elbow (so the lift is a rotation about the knee + the elbow, no sliding).
// Top: aL = aT (straight line), upper arm vertical. Down: aL solved so the bottom hip rests on the mat.
// Arms: 2-bone IK in world space (bottom arm onto the fixed forearm, top hand onto the top hip).
// Camera: 3/4 from the feet side, ~32 deg down, ~38 deg off square, so the flat forearm reads; mirrored for side B.
//   node render.mjs --scene ex-sideplank --stills 0.1,1.5,4.1,5.5 --out out/ex-sideplank/s1
//   node render.mjs --scene ex-sideplank --from 0 --to 8 --out out/ex-sideplank/loop.mp4
// Debug: &t=<s> fixed loop time · &p=<0..1> fixed lift · &side=0|1 · &yaw= &el= &d= &ty= &tx= &tz= camera · &cy= raw camera
//   height (low close-ups, e.g. &yaw=0&el=0.05&d=1.6&ty=0.1&tx=-0.55) · &nodip=1 · &rep=1 logs contacts
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const D2R = Math.PI / 180;
const LOOP = 8.0, SIDE_T = 4.0, T_OFF = 2.0;
const KNEE_LIFT = 0.004;   // here measure() includes the jogger + shoe samples: checked with horizon-level close-ups, 4 mm keeps them ON the mat (2 cm floated)
const ELB_Y = 0.045;       // elbow joint height above the mat with the forearm lying on it (forearm radius + sleeve-less skin)
const WRIST_Y = 0.035;
const HIP_LIFT = 0.02;     // down pose: the hip (joggers) rests on the mat
const KX = 0.62, KZ = 0.04; // bottom knee contact (side A at x = -KX; side B mirrored)
let THREE, r, scene, cam, rig, kit, Q, matTop = 0, dip;
let QARM = null, UA = 0.29, FA = 0.255;
let SIDES = null;           // per side: { sg, B, T, aTop, aBot, E0, W0 }
let BLOBS = [];

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);

// per side timeline (u in 0..4): lift fraction and breath (0..1)
function liftAt(u) {
  if (u < 0.2) return 0;
  if (u < 1.1) return sine((u - 0.2) / 0.9);
  if (u < 3.1) return 1;
  if (u < 3.75) return 1 - sine((u - 3.1) / 0.65);
  return 0;
}
function breathAt(u) { return u > 1.1 && u < 3.1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * (u - 1.1) / 1.0) : 0; }
const DIP_MAX = 0.6; // never a fully empty frame: Rig stays >= 40% visible through the side switch
function dipAt(u) { // opacity of the background overlay
  if (u < 0.22) return DIP_MAX * (1 - sine(u / 0.22));
  if (u > 3.8) return DIP_MAX * sine((u - 3.8) / 0.2);
  return 0;
}

// raw pose for side D (sg = +1: left side down, head to +x; sg = -1: right side down, head to -x)
function basePose(D, aL, aT, br) {
  const sg = D.sg, bend = aT - aL;
  const hf = qn('hf', 0.15), kf = D.kf != null ? D.kf : qn('kf', 1.62);
  const add = qn('ad', 0.12);       // top leg adducted a touch so it rests on the bottom one
  const pose = {
    root: { rz: -sg * (Math.PI / 2 - aL) },
    hips: [0, 0, 0], spine: [-0.01 * br, 0, sg * bend * 0.55], chest: [-0.025 * br, 0, sg * bend * 0.45],
    neck: [qn('nx', 0.02), 0, -sg * qn('nz', 0)], head: [0.02, 0, -sg * qn('hz', 0)],   // head in line with the spine (no ear-to-shoulder tilt)
    hipL: [-hf, 0, 0.04], hipR: [-hf, 0, -0.04],
    kneeL: [kf, 0, 0], kneeR: [kf, 0, 0],
    ankleL: [0.38, 0, 0], ankleR: [0.38, 0, 0],
    handL: [0.3, 0.25, 0.15], handR: [0.3, 0.25, 0.15],
    belly: 1 + 0.025 * br,
  };
  // pelvis drop: the pelvis tilts toward the mat relative to the thighs and the trunk (hip side-bend), only near the bottom
  const pd = D.aTop == null || D.aBot == null ? 0 : sg * qn('pd', 22) * D2R * clamp((D.aTop - aL) / Math.max(1e-3, D.aTop - D.aBot));
  pose.hips[2] += pd; pose.hipL[2] -= pd; pose.hipR[2] -= pd; pose.spine[2] -= pd;
  // top leg: adduct toward the bottom one (sign per side: hipL +z / hipR -z abduct in this rig)
  pose['hip' + D.T][2] += (D.T === 'L' ? -1 : 1) * add;
  return pose;
}

// grounds the pose: lowest of the bottom knee / shin / shoe on the mat (+ cloth lift), knee joint pinned at (KX, KZ)
function placePose(D, aL, aT, br) {
  const pose = basePose(D, aL, aT, br);
  const m = rig.measure(pose);
  const low = Math.min(m.y['knee' + D.B], m.y['ankle' + D.B]);
  rig.setPose(pose);
  const k = toGroup(wp('knee' + D.B));
  pose.root.y = -low + qn('kl', KNEE_LIFT); pose.root.x = -D.sg * KX - k.x; pose.root.z = KZ - k.z;
  rig.setPose(pose);
  return pose;
}

function quatFromAxes(x, y, z) { return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}
// 2-bone IK: shoulder -> elbow -> wrist onto T (world); elbow toward pole; hand: fingers along fwd, back of the hand along back
function solveArm(S, T, pole, fwd, back) {
  const sx = S === 'L' ? 1 : -1;
  const sh = rig.bones['shoulder' + S], el = rig.bones['elbow' + S], wr = rig.bones['wrist' + S];
  const Sp = sh.getWorldPosition(V());
  const dv = T.clone().sub(Sp); let d = dv.length(); const u = dv.clone().divideScalar(d);
  d = Math.min(d, (UA + FA) * 0.9995);
  const a = (UA * UA - FA * FA + d * d) / (2 * d), h = Math.sqrt(Math.max(0, UA * UA - a * a));
  const pp = pole.clone().sub(u.clone().multiplyScalar(pole.dot(u))).normalize();
  const E = Sp.clone().add(u.clone().multiplyScalar(a)).add(pp.clone().multiplyScalar(h));
  const yU = Sp.clone().sub(E).normalize();
  let zU = pp.clone().negate(); zU.sub(yU.clone().multiplyScalar(zU.dot(yU))).normalize();
  const xU = new THREE.Vector3().crossVectors(yU, zU).normalize();
  setWorldQuat(sh, quatFromAxes(xU, yU, zU).multiply(QARM[S].clone().invert()));
  const Tw = Sp.clone().add(u.clone().multiplyScalar(d));
  const yF = E.clone().sub(Tw).normalize();
  const zF = new THREE.Vector3().crossVectors(xU, yF).normalize();
  setWorldQuat(el, quatFromAxes(xU, yF, zF));
  const f = fwd.clone().normalize();
  const xH = back.clone().sub(f.clone().multiplyScalar(back.dot(f))).normalize().multiplyScalar(sx);
  const yH = f.clone().negate(), zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, d };
}

// full pose for side D at lift p (0 down .. 1 top): solve aT so the shoulder stays UA from the fixed elbow, then the arms
function solveSide(D, aL, br) {
  const g = rig.group.position.y;
  if (D.kfTop != null) D.kf = lerp(D.kfBot, D.kfTop, clamp((aL - D.aBot) / (D.aTop - D.aBot)));
  const dist = (aT) => { placePose(D, aL, aT, br); return wp('shoulder' + D.B).distanceTo(D.E0); };
  let lo = Math.max(aL - 0.05, 8 * D2R), hi = aL + 1.2, flo = dist(lo) - UA;
  for (let i = 0; i < 26; i++) { const mid = (lo + hi) / 2, fm = dist(mid) - UA; if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
  const aT = (lo + hi) / 2;
  const pose = placePose(D, aL, aT, br);
  return { pose, aT, g };
}

function armsFor(D) {
  const sg = D.sg;
  // bottom arm: wrist on the fixed forearm target, elbow onto E0 (pole straight down/back from the shoulder-wrist line)
  const bot = solveArm(D.B, D.W0, V(-D.FDIR.x, -1.1, -D.FDIR.z).normalize(), D.FDIR.clone().add(V(sg * 0.1, 0, 0)), V(0, 1, 0));
  // top arm: hand on the top hip (a little toward the front), elbow back and up
  const hp = wp('hip' + D.T), hb = wp('hips');
  const up = hp.clone().sub(hb).normalize();                       // body's "top" direction (world)
  const head = wp('head').sub(hb).normalize();
  const T = hp.clone().add(up.multiplyScalar(qn('hu', 0.1))).add(head.clone().multiplyScalar(qn('hh', 0.1))).add(V(0, 0, qn('hz2', 0.06)));
  const top = solveArm(D.T, T, V(0, 0.4, -1).add(head.clone().multiplyScalar(0.5)).normalize(), head.clone().negate().add(V(0, 0, 0.3)), V(0, 1, 0.2));
  return { bot, top };
}

function initSide(sg) {
  const D = { sg, B: sg > 0 ? 'L' : 'R', T: sg > 0 ? 'R' : 'L' };
  const g = rig.group.position.y;
  // knee flexion so the bottom shin lies level at the top (knee and shoe both on the mat); kept constant over the lift
  // (the knee is the pivot: at the bottom the shoe lifts ~8 mm instead of sliding)
  const kfFor = (aL) => {
    const f = (k) => { D.kf = k; const { pose } = solveSide(D, aL, 0); const m = rig.measure(pose); return m.y['knee' + D.B] - m.y['ankle' + D.B]; };
    let a = 1.1, b = 2.3, fa = f(a);
    for (let i = 0; i < 16; i++) { const mid = (a + b) / 2, fm = f(mid); if ((fm > 0) === (fa > 0)) { a = mid; fa = fm; } else b = mid; }
    return (a + b) / 2;
  };
  D.kf = qn('kf', 1.75);
  let lo, hi;
  for (let it = 0; it < 3; it++) {
    // top: straight line (aL = aT) with the bottom shoulder one upper arm above the elbow on the mat
    const shY = (a) => { placePose(D, a, a, 0); return toGroup(wp('shoulder' + D.B)).y; };
    const need = ELB_Y + UA;
    lo = 5 * D2R; hi = 45 * D2R;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (shY(mid) < need) lo = mid; else hi = mid; }
    D.aTop = (lo + hi) / 2 + qn('atop', 0) * D2R;
    placePose(D, D.aTop, D.aTop, 0);
    const S = wp('shoulder' + D.B);
    D.E0 = V(S.x + sg * qn('ex', 0.0), g + ELB_Y, S.z + qn('ez', 0.0));
    // forearm flat, pointing forward and ~35 deg toward the head side (as in the CU / CHA frames), fist ulnar side down
    const fa = qn('fa', 35) * D2R;
    D.FDIR = V(sg * Math.sin(fa), 0, Math.cos(fa));
    D.W0 = D.E0.clone().add(D.FDIR.clone().multiplyScalar(FA * 0.995)); D.W0.y = g + WRIST_Y;
    if (it < 2) D.kf = kfFor(D.aTop);
  }
  D.kfTop = D.kfBot = D.kf;
  // down: hip sagged to the mat. The elbow is fixed, so the trunk props up steeply (CHA start frame: trunk ~40 deg, shoulder
  // over the elbow, hip on the mat): aL solved so the trunk angle is AT_BOT (+ the pelvis drop) -> hip on the mat
  const AT_BOT = qn('atb', 51) * D2R;
  D.aBot = 0; // provisional for the pelvis-drop ramp
  lo = -15 * D2R; hi = D.aTop - 0.01;
  for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; D.aBot = mid; if (solveSide(D, mid, 0).aT > AT_BOT) lo = mid; else hi = mid; }
  D.aBot = (lo + hi) / 2;
  console.warn('[sideplank] knee flex', (D.kf / D2R).toFixed(1));
  const sb = solveSide(D, D.aBot, 0);
  if (Q.get('scan')) for (let a = -10; a <= 60; a += 5) { placePose(D, D.aBot, a * D2R, 0); const s = wp('shoulder' + D.B); console.warn('[scan] aT', a, 'dist', s.distanceTo(D.E0).toFixed(3), 'S', toGroup(s).toArray().map((x) => x.toFixed(3)).join(',')); }
  console.warn('[sideplank] side', sg, 'aTop', (D.aTop / D2R).toFixed(1), 'aBot', (D.aBot / D2R).toFixed(1), 'aT bot', (sb.aT / D2R).toFixed(1), 'E0', D.E0.toArray().map((x) => x.toFixed(3)).join(','));
  return D;
}

function blobTex() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(2,6,20,0.85)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.45)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    const BG = 'radial-gradient(75% 32% at 50% 50%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    const bg = document.createElement('div'); bg.style.cssText = 'position:absolute;inset:0;background:' + BG; root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    dip = document.createElement('div'); dip.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;background:' + BG; root.appendChild(dip);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    kit.shadow.visible = false;   // own contact blobs instead of the head-to-feet ellipse
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 1.6, l: 2.3, color: '#2B3A63' });
    mat.rotation.y = Math.PI / 2; mat.position.z = 0.12; scene.add(mat);
    matTop = mat.userData.top; rig.group.position.y = matTop; rig.group.updateMatrixWorld(true);
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    SIDES = [initSide(1), initSide(-1)];
    const tex = blobTex();
    const mk = () => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })); m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); return m; };
    BLOBS = { fore: mk(), knee: mk(), shoe: mk(), hip: mk(), body: mk() };
    console.warn('[sideplank] UA', UA.toFixed(3), 'FA', FA.toFixed(3));
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    // loop starts mid-hold on the left side (clean first frame / poster); the dips fall at 2 s and 6 s
    const tt = (((t + T_OFF) % LOOP) + LOOP) % LOOP;
    const si = Q.get('side') != null ? parseInt(Q.get('side'), 10) : (tt < SIDE_T ? 0 : 1);
    const u = tt % SIDE_T;
    const D = SIDES[si];
    const p = Q.get('p') != null ? parseFloat(Q.get('p')) : liftAt(u);
    const br = breathAt(u) * qn('br', 1);
    const aL = lerp(D.aBot, D.aTop, p);
    const { aT } = solveSide(D, aL, br);
    const arms = armsFor(D);
    kit.update();
    rig.group.updateMatrixWorld(true);
    dip.style.opacity = Q.get('nodip') ? '0' : String(dipAt(u));
    // contact shadows: forearm (elbow -> wrist), knee + shin, shoe, hip (only while it is near the mat), soft body shade
    const gy = matTop + 0.002, sg = D.sg;
    const E = D.E0, W = D.W0;
    BLOBS.fore.position.set((E.x + W.x) / 2, gy, (E.z + W.z) / 2); BLOBS.fore.scale.set(0.14, FA + 0.26, 1); BLOBS.fore.rotation.z = Math.atan2(W.x - E.x, -(W.z - E.z));
    const kn = wp('knee' + D.B), an = wp('ankle' + D.B);
    BLOBS.knee.position.set((kn.x + an.x) / 2 - sg * 0.01, gy, (kn.z + an.z) / 2); BLOBS.knee.scale.set(0.2, Math.abs(kn.z - an.z) + 0.26, 1);
    BLOBS.shoe.position.set(an.x, gy, an.z - 0.08); BLOBS.shoe.scale.set(0.17, 0.3, 1);
    const hp = wp('hip' + D.B);
    const hipH = toGroup(hp).y;
    BLOBS.hip.position.set(hp.x, gy, hp.z + 0.02); BLOBS.hip.scale.set(0.36, 0.3, 1);
    BLOBS.hip.material.opacity = clamp(1 - p * 1.4) * 0.85;
    const sh = wp('shoulder' + D.B);
    BLOBS.body.position.set((kn.x + sh.x) / 2, gy - 0.0005, (kn.z + sh.z) / 2); BLOBS.body.scale.set(Math.abs(sh.x - kn.x) + 0.4, 0.55, 1);
    BLOBS.body.material.opacity = 0.45;
    if (Q.get('rep')) {
      const pose = placePose(D, aL, aT, br);
      const mm = rig.measure(pose); rig.setPose(placePose(D, aL, aT, br)); armsFor(D);
      console.warn('[low]', 'knee', mm.y['knee' + D.B].toFixed(3), 'ankle', mm.y['ankle' + D.B].toFixed(3), 'hip', mm.y['hip' + D.B].toFixed(3), 'hips', mm.y.hips.toFixed(3), 'topKnee', mm.y['knee' + D.T].toFixed(3), 'topAnk', mm.y['ankle' + D.T].toFixed(3), 'elbowSamp', mm.y['elbow' + D.B].toFixed(3));
      console.warn('[rep]', tt.toFixed(2), 'p', p.toFixed(2), 'aL', (aL / D2R).toFixed(1), 'aT', (aT / D2R).toFixed(1), 'hipH', hipH.toFixed(3), 'shY', toGroup(sh).y.toFixed(3), 'elbow', arms.bot.E.toArray().map((x) => x.toFixed(3)).join(','));
    }
    // camera: front, elevated, turned toward the head; mirrored per side
    const yaw = qn('yaw', -sg * 38 * D2R), el = qn('el', 32 * D2R), d = qn('d', 6.5);   // 3/4 from the feet side: the forearm on the mat reads (not aimed at the lens)
    const tx = qn('tx', -sg * 0.1), ty = qn('ty', 0.36), tz = qn('tz', -0.05);
    const cy = Q.get('cy') != null ? parseFloat(Q.get('cy')) : null;
    const ch = Math.cos(el) * d;
    cam.position.set(tx + Math.sin(yaw) * ch, cy != null ? cy : ty + Math.sin(el) * d, tz + Math.cos(yaw) * ch); cam.lookAt(tx, ty, tz);
    r.render(scene, cam);
  },
};
