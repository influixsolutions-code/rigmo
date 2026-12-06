// App exercise loop: BODYWEIGHT SQUAT (app id "squat"). Seamless loop = 2 reps of REP = 2.5 s (5.0 s).
// Per rep (PureGym side-view clip, app/ex-ref/squat/REF.md): 1.2 s down (hips back first, arms rise forward),
// 0.3 s pause at the bottom, ~0.85 s up (hips and chest rise together), arms settle by 2.5 s. No bounce, no lean-back.
// Bottom (pg_06..pg_08): thighs ~parallel (thigh ~80 deg from vertical), shin ~30 deg forward, trunk ~40 deg lean
// (about parallel to the shin), neutral spine, arms reaching forward ~parallel to the floor, heels down.
// Motion model: drivers per frame = thigh angle th, shin angle sh, trunk lean ln, arm angle, neck extension.
//   The pelvis (root) is placed from th/sh in the sagittal plane; then each leg is solved by 2-bone IK onto a FIXED
//   ankle point, with the knee plane turned toward the toes (knees track over the 2nd-3rd toe, never in), and the foot
//   is locked to a fixed world orientation (flat, toes out ~12 deg). So the feet never slide, sink or lift.
// Camera: 3/4 front-side (~33 deg off profile), hip height, fixed. Rig ~75% of the 4:5 centre crop (1080x1350, y 285..1635).
//   node render.mjs --scene ex-squat --stills 0,0.4,0.8,1.2 --out out/ex-squat/s1
//   node render.mjs --scene ex-squat --from 0 --to 5 --out out/ex-squat/loop.mp4
// Debug: &t=<s> fixed loop time · &yaw= &cy= &d= &ty= camera overrides · &rep=1 logs the sole heights per frame
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const REP = 2.5, LOOP = 2 * REP;
const D2R = Math.PI / 180;
const TOE = 12 * D2R;       // toes turned out (each foot)
const WIDEN = 0.04;         // stance: rest ankle x + this (hip-to-shoulder width)
let THREE, r, scene, cam, rig, kit, Q;
let REST; // rest-pose data for the leg IK
let SHADOWS = [];

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const prog = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;

// depth 0 (standing) .. 1 (bottom) over one rep
function depth(t) {
  if (t < 1.2) return Math.pow(sine(t / 1.2), 1.12);
  if (t < 1.5) return 1;
  return 1 - sine(prog(t, 1.5, 2.35));
}
// arms: world angle forward from hanging (deg)
function armAng(t) {
  const up = sine(prog(t, 0.0, 0.85)), down = sine(prog(t, 1.62, 2.5));
  return mix(5, 92, up * (1 - down));
}

// drivers -> degrees
function drivers(t) {
  const p = depth(t);
  return {
    p,
    th: mix(4, 86, p),                         // thigh from vertical (forward)
    sh: mix(3, 32, Math.pow(p, 1.18)),       // shin from vertical (forward), knees lag slightly: hips go back first
    ln: mix(0, 44, 1 - Math.pow(1 - p, 1.5)),         // trunk lean, leads a little
    arm: armAng(t),
    neck: 20 * p,                              // extension relative to the trunk (gaze ~2 m ahead at the bottom)
  };
}

const v3 = () => new THREE.Vector3();
const qW = (b) => b.getWorldQuaternion(new THREE.Quaternion());
const pW = (b) => b.getWorldPosition(new THREE.Vector3());
// rotation taking the orthonormal frame (a0, h0) to (a1, h1)
function frameQ(a0, h0, a1, h1) {
  const m = (a, h) => { const x = a.clone().normalize(), y = h.clone().sub(x.clone().multiplyScalar(h.dot(x))).normalize(), z = x.clone().cross(y); return new THREE.Matrix4().makeBasis(x, y, z); };
  const M0 = m(a0, h0), M1 = m(a1, h1);
  return new THREE.Quaternion().setFromRotationMatrix(M1.multiply(M0.transpose()));
}
const toEuler = (q) => { const e = new THREE.Euler().setFromQuaternion(q, 'XYZ'); return [e.x, e.y, e.z]; };

function initRest() {
  const B = rig.bones;
  rig.setPose({});
  const R = { bind: {}, side: {} };
  for (const j of ['hipL', 'kneeL', 'ankleL', 'hipR', 'kneeR', 'ankleR']) R.bind[j] = B[j].quaternion.clone();
  for (const S of ['L', 'R']) {
    const H = pW(B['hip' + S]), K = pW(B['knee' + S]), A = pW(B['ankle' + S]);
    const qH = qW(B['hip' + S]), qK = qW(B['knee' + S]), qA = qW(B['ankle' + S]);
    const hingeW = new THREE.Vector3(1, 0, 0).applyQuaternion(qK);
    const s = Math.sign(A.x) || (S === 'L' ? 1 : -1);
    R.side[S] = {
      L1: H.distanceTo(K), L2: K.distanceTo(A),
      a1: K.clone().sub(H).applyQuaternion(qH.clone().invert()), h1: hingeW.clone().applyQuaternion(qH.clone().invert()),
      a2: A.clone().sub(K).applyQuaternion(qK.clone().invert()), h2: new THREE.Vector3(1, 0, 0),
      A: new THREE.Vector3(A.x + s * WIDEN, A.y, A.z),
      foot: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s * TOE).multiply(qA),
      toe: new THREE.Vector3(Math.sin(s * TOE), 0, Math.cos(s * TOE)),
      s,
    };
  }
  console.warn('[squat] rest', JSON.stringify({ L1: R.side.L.L1.toFixed(3), L2: R.side.L.L2.toFixed(3), AL: R.side.L.A.toArray().map((x) => x.toFixed(3)), AR: R.side.R.A.toArray().map((x) => x.toFixed(3)), par: [B.kneeL.parent === B.hipL, B.ankleL.parent === B.kneeL] }));
  return R;
}

function poseAt(t) {
  const d = drivers(t), ln = d.ln * D2R, arm = d.arm * D2R, nk = d.neck * D2R;
  const ka = clamp((d.arm - 5) / 87); // arm raise fraction
  const pose = {
    hips: [0.8 * ln, 0, 0], spine: [0.15 * ln + 0.02, 0, 0], chest: [0.05 * ln - 0.03, 0, 0],
    neck: [0.04 - 0.5 * nk, 0, 0], head: [-0.03 - 0.5 * nk, 0, 0],
    shoulderL: [0.04 - (arm - 5 * D2R) - ln * ka, 0, -0.2 * ka], elbowL: [mix(-0.1, 0.12, ka), 0, 0], wristL: [mix(0, 0.08, ka), 0, 0],
    handL: [mix(0.3, 0.18, ka), mix(0.24, 0.12, ka), mix(0.15, 0.08, ka)], handR: [mix(0.34, 0.18, ka), mix(0.26, 0.12, ka), mix(0.18, 0.08, ka)],
    root: { x: 0, y: 0, z: 0 },
  };
  // arms forward: the shoulder flexion is relative to the chest, so add the trunk lean (only once the arms are up)
  pose.shoulderR = [pose.shoulderL[0], 0, -pose.shoulderL[2]]; pose.elbowR = pose.elbowL.slice(); pose.wristR = pose.wristL.slice();
  rig.setPose(pose);
  const B = rig.bones, L = REST.side.L, R = REST.side.R;
  // pelvis placement from the sagittal leg angles
  const th = d.th * D2R, sh = d.sh * D2R;
  const vy = L.L2 * Math.cos(sh) + L.L1 * Math.cos(th), vz = L.L2 * Math.sin(sh) - L.L1 * Math.sin(th);
  const H0L = pW(B.hipL), H0R = pW(B.hipR);
  const dx = Math.abs(L.A.x - H0L.x);
  const vy2 = Math.sqrt(Math.max(0.01, vy * vy - dx * dx));
  const Ay = (L.A.y + R.A.y) / 2, Az = (L.A.z + R.A.z) / 2;
  const root = { x: 0, y: Ay + vy2 - (H0L.y + H0R.y) / 2, z: Az + vz - (H0L.z + H0R.z) / 2 };
  pose.root = root;
  const qPel = qW(B.hipL.parent);
  for (const S of ['L', 'R']) {
    const P = REST.side[S];
    const H = pW(B['hip' + S]).add(new THREE.Vector3(root.x, root.y, root.z));
    const w = P.A.clone().sub(H); let dd = w.length(); const wn = w.clone().normalize();
    dd = clamp(dd, Math.abs(P.L1 - P.L2) + 0.01, (P.L1 + P.L2) * 0.99985);
    const a = (P.L1 * P.L1 - P.L2 * P.L2 + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, P.L1 * P.L1 - a * a));
    const pole = P.toe.clone().sub(wn.clone().multiplyScalar(P.toe.dot(wn))).normalize();
    const K = H.clone().add(wn.clone().multiplyScalar(a)).add(pole.clone().multiplyScalar(h));
    const Aeff = H.clone().add(wn.clone().multiplyScalar(dd));
    const u1 = K.clone().sub(H), u2 = Aeff.clone().sub(K);
    const hinge = P.toe.clone().cross(wn).normalize();
    const qT = frameQ(P.a1, P.h1, u1, hinge), qK = frameQ(P.a2, P.h2, u2, hinge);
    const loc = (qParent, qWorld, bind) => bind.clone().invert().multiply(qParent.clone().invert().multiply(qWorld));
    pose['hip' + S] = toEuler(loc(qPel, qT, REST.bind['hip' + S]));
    pose['knee' + S] = toEuler(loc(qT, qK, REST.bind['knee' + S]));
    pose['ankle' + S] = toEuler(loc(qK, P.foot, REST.bind['ankle' + S]));
  }
  return { pose, d };
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    // app background: navy with one soft blue radial glow behind the subject (same as the other move loops)
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 47%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    { const mat = createMat(THREE, { uniforms: rig.uniforms, w: 1.3, l: 1.05, color: '#2B3A63' }); scene.add(mat); rig.group.position.y = mat.userData.top; } // same studio mat as the other moves
    // camera on -x (Rig's right side, ~33 deg off profile toward the front): key light from the camera side, lime rim behind
    kit.key.position.set(-3.0, 3.1, 2.6); kit.rim.position.set(3.0, 1.4, -2.2);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    REST = initRest();
    // contact shadows under each shoe: without them, from the app camera the feet read as sunk into the mat at the bottom
    {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, 'rgba(2,6,20,0.95)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.6)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(cv);
      SHADOWS = ['L', 'R'].map((S) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
        m.rotation.x = -Math.PI / 2; m.renderOrder = 1; m.userData.S = S; scene.add(m); return m;
      });
    }
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const tr = ((t % REP) + REP) % REP;
    const { pose } = poseAt(tr);
    rig.setPose(pose);
    if (Q.get('rep')) {
      const m = rig.measure(pose); rig.setPose(pose);
      console.warn('[rep] t', t.toFixed(2), 'soleY', m.y.ankleL.toFixed(4), m.y.ankleR.toFixed(4), 'minY', m.minY.toFixed(4), 'ankZ', m.z.ankleL.toFixed(3), m.zMax.ankleL.toFixed(3), 'root', JSON.stringify(pose.root), 'knee', pose.kneeL.map((x) => x.toFixed(2)).join(','), 'ank', pose.ankleL.map((x) => x.toFixed(2)).join(','));
    }
    kit.update();
    rig.group.updateMatrixWorld(true);
    for (const sh of SHADOWS) {
      const S = sh.userData.S, A = pW(rig.bones['ankle' + S]), s = S === 'L' ? 1 : -1;
      const fx = Math.sin(s * TOE), fz = Math.cos(s * TOE);
      sh.position.set(A.x + fx * 0.06, rig.group.position.y + 0.002, A.z + fz * 0.06);
      sh.rotation.z = -s * TOE; sh.scale.set(0.2, 0.42, 1);
    }
    const yaw = parseFloat(Q.get('yaw') || String(-(90 - 33) * D2R)), dist = parseFloat(Q.get('d') || '6.5');
    const ty = parseFloat(Q.get('ty') || '0.86'), cy = parseFloat(Q.get('cy') || '1.4'), tz = parseFloat(Q.get('tz') || '0.12');
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
