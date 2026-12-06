// App exercise loop: FOREARM PLANK hold (app id "plank"). 4 s seamless loop = one slow breath (2 s in, 2 s out), frame(4) == frame(0).
// Reference (app/ex-ref/plank/REF.md; NASM side profile, HSS, E3 Rehab): forearms flat and parallel, elbows under the
// shoulders (upper arm vertical, elbow ~90), one straight line heels-hips-shoulders-head rising ~10 deg toward the head,
// hip ~3 flex (glutes squeezed, no pike, no sag), knees straight, toes tucked, neck long (gaze just ahead of the hands).
// Motion model: contacts are FIXED world points (toe tips, elbows, wrists). Per loop phase the drivers (hip flex, spine /
// chest breathing bend) are set, then the trunk incline th and the root are solved (bisection, precomputed table in init)
// so the toe tips stay on their spot on the mat and the shoulder sits one upper-arm length above the fixed elbow.
// The arms are a 2-bone IK onto the fixed wrist with the elbow pulled to its fixed point; hands flat, fingers forward.
// Camera: pure side profile from Rig's left (head to screen right), ~11 deg down so the mat reads as floor; fixed.
//   node render.mjs --scene ex-plank --stills 0,1,2,3 --out out/ex-plank/s1
//   node render.mjs --scene ex-plank --from 0 --to 4 --out out/ex-plank/loop.mp4
// Debug: &t=<s> fixed loop time · &yaw= &cy= &d= &ty= &tz= camera overrides · &rep=1 logs contacts per frame
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

let THREE, r, scene, cam, rig, kit, Q;
let QARM = null, UA = 0.29, FA = 0.255, TAB = null, ELB = null, WRI = null, SHADOWS = [];
const D2R = Math.PI / 180;
const LOOP = 4.0, N = 32;
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);
// contact heights above the mat (group y). The arm skin is ~3.5 cm thick around the elbow; the shoe is sampled exactly.
let ELBOW_Y = 0.04, WRIST_Y = 0.03, TOE_LIFT = 0.002, TOE_Z = -0.8, ELBOW_IN = 0.0, ELBOW_BACK = 0.0;

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
// breath: 0 at exhale end (t=0/4), 1 at inhale top (t=2); brace: glute squeeze peaking at t=3
const breath = (t) => 0.5 - 0.5 * Math.cos(2 * Math.PI * t / LOOP);
const brace = (t) => Math.max(0, Math.sin(Math.PI * (t - 2) / 2)) ** 2;   // 0 on 0..2, peak 1 at t=3, 0 at t=4

// pose for trunk incline th (rad, trunk long axis above the floor), breath b, brace g
function basePose(th, b, g) {
  const hipF = (qn('hip', 3) - 1.0 * g) * D2R;          // ~3 deg hip flex, 2 deg on the brace (glute squeeze)
  const knee = qn('knee', 2) * D2R;
  return {
    root: { rx: Math.PI / 2 - th },
    hips: [qn('pt', -0.03) - 0.01 * g, 0, 0],          // light posterior pelvic tilt, a bit more on the brace
    spine: [qn('sp', 0.02) - 0.025 * b, 0, 0], chest: [qn('ch', 0.08) + 0.012 * b, 0, 0],  // inhale: back rises ~0.5 cm
    neck: [qn('nk', -0.03), 0, 0], head: [qn('hd', 0.0), 0, 0],
    hipL: [-hipF, 0, 0.03], hipR: [-hipF, 0, -0.03],
    kneeL: [knee, 0, 0], kneeR: [knee, 0, 0],
    ankleL: [qn('ank', 0.35), 0, 0], ankleR: [qn('ank', 0.35), 0, 0],   // heels pushed back: shoe ~65 deg to the mat (NASM)
  };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());

// sets the pose so the lowest shoe point sits on the mat and the ankles are at z = TOE_Z; returns the pose
function placePose(th, b, g) {
  const pose = basePose(th, b, g);
  const m = rig.measure(pose);
  const low = Math.min(m.y.ankleL, m.y.ankleR);
  rig.setPose(pose);
  const az = (toGroup(wp('ankleL')).z + toGroup(wp('ankleR')).z) / 2;
  pose.root.y = -low + TOE_LIFT; pose.root.z = TOE_Z - az;
  rig.setPose(pose);
  pose._m = m;
  return pose;
}
const shY = () => (toGroup(wp('shoulderL')).y + toGroup(wp('shoulderR')).y) / 2;
// incline where the shoulder sits one upper-arm length above the elbow contact
function solveTh(b, g) {
  const need = ELBOW_Y + UA;
  let lo = 0, hi = 30 * D2R;
  for (let i = 0; i < 26; i++) { const mid = (lo + hi) / 2; placePose(mid, b, g); if (shY() < need) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

function quatFromAxes(x, y, z) { return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}
// 2-bone IK: shoulder -> elbow -> wrist onto T (world), elbow toward the pole point P; hand flat, fingers forward
function solveArm(S, T, P, sx) {
  const sh = rig.bones['shoulder' + S], el = rig.bones['elbow' + S], wr = rig.bones['wrist' + S];
  const Sp = sh.getWorldPosition(V());
  const dv = T.clone().sub(Sp); let d = dv.length(); const u = dv.clone().divideScalar(d);
  d = Math.min(d, (UA + FA) * 0.9995);
  const a = (UA * UA - FA * FA + d * d) / (2 * d), h = Math.sqrt(Math.max(0, UA * UA - a * a));
  const pole = P.clone().sub(Sp);
  const pp = pole.sub(u.clone().multiplyScalar(pole.dot(u))).normalize();
  const E = Sp.clone().add(u.clone().multiplyScalar(a)).add(pp.clone().multiplyScalar(h));
  const yU = Sp.clone().sub(E).normalize();
  let zU = pp.clone().negate(); zU.sub(yU.clone().multiplyScalar(zU.dot(yU))).normalize();
  const xU = new THREE.Vector3().crossVectors(yU, zU).normalize();
  setWorldQuat(sh, quatFromAxes(xU, yU, zU).multiply(QARM[S].clone().invert()));
  const Tw = Sp.clone().add(u.clone().multiplyScalar(d));
  const yF = E.clone().sub(Tw).normalize();
  // forearm roll: keep its local x horizontal (thumb side up-ish, palm toward the mat)
  let xF = V(0, 1, 0).cross(yF).normalize(); if (xF.x * sx < 0) xF.negate();
  const zF = new THREE.Vector3().crossVectors(xF, yF).normalize();
  setWorldQuat(el, quatFromAxes(xF, yF, zF));
  const fwd = V(sx * qn('hfo', 0.06), 0, 1).normalize();
  const xH = V(0, sx, 0), yH = fwd.clone().negate(), zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, d };
}

function shadowTex() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(2,6,20,0.9)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.5)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

function poseAt(t) {
  const k = ((t % LOOP) + LOOP) % LOOP / LOOP * N, i = Math.floor(k) % N, f = k - Math.floor(k);
  const th = lerp(TAB[i], TAB[(i + 1) % N], f);
  return placePose(th, breath(t), brace(t));
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    ELBOW_Y = qn('ey', ELBOW_Y); WRIST_Y = qn('wy', WRIST_Y); TOE_LIFT = qn('tl', TOE_LIFT);
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 47%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 2.05, color: '#2B3A63' }); scene.add(mat);
    rig.group.position.y = mat.userData.top; rig.group.updateMatrixWorld(true);
    // camera on -x (Rig's left side): key light from the camera side, lime rim from behind
    kit.key.position.set(-3.2, 3.0, 1.6); kit.rim.position.set(3.0, 1.6, -1.4);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    // contacts from the exhale-end pose: elbows straight under the shoulders, wrists one forearm length ahead
    const th0 = solveTh(0, 0); placePose(th0, 0, 0);
    // centre the body (toe tip .. fingertips) on the mat
    const sL = toGroup(wp('shoulderL')), sR = toGroup(wp('shoulderR'));
    const span = (sL.z + FA + 0.18) - (TOE_Z - 0.12); const shift = -((sL.z + FA + 0.18) + (TOE_Z - 0.12)) / 2;
    TOE_Z += shift; placePose(th0, 0, 0);
    const s2L = toGroup(wp('shoulderL')), s2R = toGroup(wp('shoulderR'));
    ELB = {}; WRI = {};
    for (const [S, s] of [['L', s2L], ['R', s2R]]) {
      const sx = S === 'L' ? 1 : -1;
      const ex = s.x - sx * ELBOW_IN, ez = s.z - ELBOW_BACK;
      ELB[S] = rig.group.localToWorld(V(ex, ELBOW_Y, ez));
      WRI[S] = rig.group.localToWorld(V(ex, WRIST_Y, ez + Math.sqrt(Math.max(0, FA * FA - (ELBOW_Y - WRIST_Y) ** 2))));
    }
    // table of the incline over the loop (breathing + brace change the hip / spine; contacts stay fixed)
    TAB = []; for (let i = 0; i < N; i++) { const t = i / N * LOOP; TAB.push(solveTh(breath(t), brace(t))); }
    console.warn('[plank] th0', (th0 / D2R).toFixed(2), 'tab', TAB.map((x) => (x / D2R).toFixed(2)).join(','), 'UA', UA.toFixed(3), 'FA', FA.toFixed(3), 'span', span.toFixed(2), 'TOE_Z', TOE_Z.toFixed(3), 'elbow', s2L.x.toFixed(3), s2L.z.toFixed(3));
    // contact shadows: forearms (long ellipse elbow -> hand) and toe tips
    const tex = shadowTex();
    const mk = (sxz) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })); m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); m.scale.set(...sxz, 1); return m; };
    SHADOWS = [];
    for (const S of ['L', 'R']) {
      const e = ELB[S], w = WRI[S], sh = mk([0.13, FA + 0.24]);
      sh.position.set((e.x + w.x) / 2, mat.userData.top + 0.002, (e.z + w.z) / 2 + 0.05); SHADOWS.push(sh);
    }
    for (const S of ['L', 'R']) { const sh = mk([0.11, 0.13]); sh.userData.toe = S; SHADOWS.push(sh); }
    // soft body shadow under the whole plank (very faint)
    { const sh = mk([0.5, 1.6]); sh.material.opacity = 0.35; sh.position.set(0, mat.userData.top + 0.001, (TOE_Z + ELB.L.z) / 2 + 0.05); SHADOWS.push(sh); }
    kit.prewarm(r, cam);
    // optional handles for host scenes (reel07): rig / scene / renderer; frame() calls this.camHook(cam) before rendering if set
    this.rig = rig; this.scene = scene; this.renderer = r; this.kit = kit;
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const pose = poseAt(t);
    const arms = {};
    for (const [S, sx] of [['L', 1], ['R', -1]]) arms[S] = solveArm(S, WRI[S], ELB[S], sx);
    kit.update();
    rig.group.updateMatrixWorld(true);
    // toe shadows follow the measured lowest shoe point (the toe tips)
    for (const sh of SHADOWS) if (sh.userData.toe) {
      const S = sh.userData.toe, a = wp('ankle' + S), zt = pose._m.zMax['ankle' + S] + pose.root.z;
      sh.position.set(a.x, rig.group.position.y + 0.002, rig.group.localToWorld(V(0, 0, zt)).z - qn('tso', 0.035));
    }
    if (Q.get('rep')) {
      const m = pose._m;
      console.warn('[rep] t', t.toFixed(2), 'toeY', (m.y.ankleL + pose.root.y).toFixed(4), 'kneeY', (Math.min(m.y.kneeL, m.y.kneeR) + pose.root.y).toFixed(3), 'hipY', (Math.min(m.y.hips, m.y.hipL) + pose.root.y).toFixed(3),
        'elbowErr', arms.L.E.distanceTo(ELB.L).toFixed(4), arms.R.E.distanceTo(ELB.R).toFixed(4), 'shY', shY().toFixed(3));
    }
    const yaw = qn('yaw', -Math.PI / 2), dist = qn('d', 7.6);
    const ty = qn('ty', 0.3), cy = qn('cy', 1.55), tz = qn('tz', 0.0);
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (this.camHook) this.camHook(cam);
    r.render(scene, cam);
  },
};
