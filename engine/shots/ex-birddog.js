// App exercise loop: BIRD DOG, alternating (app id "birddog"). Seamless loop = 2 sides x 2.5 s = 5.0 s (frame(5) == frame(0)).
// Per side (E3 Rehab side-view clip, app/ex-ref/birddog/REF.md): 1.0 s reach, 0.6 s hold (exhale, reach long), 0.9 s return.
//   side A (0..2.5 s): right arm + left leg (the near leg, camera on Rig's left);  side B (2.5..5 s): left arm + right leg.
// Tabletop: wrists under the shoulders (arms ~vertical, soft elbows), knees under the hips, shins + shoe tops on the mat,
//   trunk ~horizontal, neutral neck (gaze on the mat a little ahead of the hands).
// Full reach: arm in line with the trunk (thumb up), leg straight back level with the trunk (heel pushing back), pelvis level.
// Motion model: trunk / legs by setPose with a FIXED root (solved once so the knees + shins rest ON the mat incl. the
//   joggers, KNEE_LIFT); arms by a 2-bone IK onto world targets: the support palm is a fixed point on the mat (no sliding),
//   the reach hand follows an arc around the shoulder (lift 3 cm first, then forward to the trunk line).
// Camera: side profile turned ~12 deg toward the head, a little above the body, looking down ~10 deg so the mat reads as floor.
//   node render.mjs --scene ex-birddog --stills 0,0.4,0.7,1,1.6,2,2.5,3.5 --out out/ex-birddog/s1
//   node render.mjs --scene ex-birddog --from 0 --to 5 --out out/ex-birddog/loop.mp4
//   bash out/ex-encode.sh birddog 5 1.3
// Debug: &t=<s> fixed time · &yaw= &cy= &d= &ty= &tz= camera · &lift= knee/shin lift · &rep=1 logs contacts
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const D2R = Math.PI / 180;
const SIDE = 2.5, LOOP = 2 * SIDE, REACH = 1.0, HOLD = 0.6, BACK = 0.9;
let KNEE_LIFT = 0.016;        // measure() samples the body; the joggers / shoes are ~2 cm thicker -> lift so cloth rests ON the mat
const WRIST_Y = 0.028;        // wrist joint above the mat with the palm flat
let THREE, r, scene, cam, rig, kit, Q;
let QARM, UA = 0.29, FA = 0.255, TH = 0, ROOT = null, HAND = null, CZ = 0;
let SH = [];

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const mix = (a, b, k) => a + (b - a) * k;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());

// reach fraction of one side (0 tabletop .. 1 full reach)
function reachK(u) {
  if (u < REACH) return Math.pow(sine(u / REACH), 0.72);
  if (u < REACH + HOLD) return 1;
  return 1 - sine((u - REACH - HOLD) / BACK);
}

// leg angles (deg) for reach fraction k: tabletop hip 90 / knee 90, lift-off (k .3) hip 75 / knee 80,
// mid (k .7) hip 30 / knee 35, full hip 0 / knee 3. Knee keeps the shin just above horizontal all the way.
const qk = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);
function legAt(k) {
  const hip = 90 * (1 - Math.pow(k, 0.9));
  const knee = Math.max(3, Math.min(99, hip + qk('kt', -2) * (1 - k) + 12 * Math.sin(Math.PI * k)));
  return { hip, knee };
}

function basePose(kA, kB) {
  // kA: reach of the LEFT leg (side A), kB: reach of the RIGHT leg (side B)
  const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);
  const p = {
    root: { rx: Math.PI / 2 - TH, ...(ROOT || {}) },
    hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0],
    neck: [qn('nk', -0.2), 0, 0], head: [qn('hd', -0.16), 0, 0],
    handL: [0.04, 0.03, 0.1], handR: [0.04, 0.03, 0.1],
  };
  for (const [S, s, k] of [['L', 1, kA], ['R', -1, kB]]) {
    const { hip, knee } = legAt(k);
    const flex = hip * D2R - TH;                       // thigh vertical at tabletop whatever the trunk tilt
    const ab = qk('ab0', 0.03) + 0.16 * Math.sin(Math.PI * clamp(k / 0.35)) * (k < 0.35 ? 1 : 0); // brief abduction lifts the knee off the mat early
    p['hip' + S] = [-flex, 0, s * ab];
    p['knee' + S] = [knee * D2R, 0, 0];
    // ankle: plantar-flexed at tabletop (shoe top on the mat) -> neutral at the reach (heel pushes back)
    p['ankle' + S] = [mix(qn('ank', 1.06), 0.05, sine(k)), 0, -s * 0.04];
  }
  return p;
}

function quatFromAxes(x, y, z) { return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}

// 2-bone IK: shoulder -> elbow -> wrist onto T (world), elbow toward pole. Hand frame: back-of-hand direction `back`, fingers `fing`.
function solveArm(S, T, pole, back, fing) {
  const sh = rig.bones['shoulder' + S], el = rig.bones['elbow' + S], wr = rig.bones['wrist' + S];
  const sx = S === 'L' ? 1 : -1;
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
  // hand: local x*sx = back of the hand, local -y = fingers
  const yH = fing.clone().normalize().negate();
  let xH = back.clone().multiplyScalar(sx); xH.sub(yH.clone().multiplyScalar(xH.dot(yH))).normalize();
  const zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, Sp };
}

// arm of side S with reach fraction k
function armAt(S, k) {
  const sx = S === 'L' ? 1 : -1;
  const Sp = wp('shoulder' + S);
  const H = HAND[S];
  const plant = (k <= 0.0001);
  // support / planted: fixed palm, elbows soft, pointing back
  if (plant) return solveArm(S, H, V(sx * 0.25, 0.1, -1).normalize(), V(0, 1, 0), V(sx * 0.14, -0.045, 1));
  // reach: angle phi from the planted direction to the trunk line (slightly above horizontal = trunk tilt)
  const R0 = H.clone().sub(Sp);
  const phi0 = Math.atan2(R0.z, -R0.y), phi1 = Math.PI / 2 + TH + 2 * D2R;
  const L0 = Math.hypot(R0.y, R0.z), L1 = (UA + FA) * 0.997;
  const kk = Math.pow(sine(clamp((k - 0.04) / 0.96)), 0.85);
  const phi = mix(phi0, phi1, kk);
  const len = mix(L0, L1, kk) - 0.012 * Math.sin(Math.PI * kk);                   // elbow ~10 deg mid-path
  const lift = 0.035 * sine(k / 0.22) * (1 - kk);                                // palm leaves the mat straight up first
  const x = mix(H.x, Sp.x + sx * 0.03, kk);
  const T = V(x, Sp.y - Math.cos(phi) * len + lift, Sp.z + Math.sin(phi) * len);
  const pole = V(sx * mix(0.25, 1.0, kk), mix(0.1, -0.3, kk), mix(-1, -0.2, kk)).normalize();
  const back = V(0, 1, 0).lerp(V(1, 0, 0), sine(clamp((k - 0.1) / 0.6))).normalize();  // palm down -> thumb up
  const fing = V(sx * 0.14, -0.045, 1).lerp(T.clone().sub(Sp).normalize(), sine(clamp(k / 0.5)));
  return solveArm(S, T, pole, back, fing);
}

function apply(t) {
  const u = ((t % LOOP) + LOOP) % LOOP;
  const kA = u < SIDE ? reachK(u) : 0, kB = u >= SIDE ? reachK(u - SIDE) : 0;
  const pose = basePose(kA, kB);
  rig.setPose(pose);
  // side A reaches with the RIGHT arm + LEFT leg; side B with the LEFT arm + RIGHT leg
  const aL = armAt('L', kB), aR = armAt('R', kA);
  return { pose, kA, kB, aL, aR };
}

function shadowTex(THREE) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(2,6,20,0.9)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.5)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    if (Q.get('lift')) KNEE_LIFT = parseFloat(Q.get('lift'));
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 50%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    kit.key.position.set(-2.6, 3.1, 2.8); kit.rim.position.set(3.4, 1.4, -1.8);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.8, l: 2.0, color: '#2B3A63' });
    scene.add(mat);
    rig.group.position.y = mat.userData.top; rig.group.updateMatrixWorld(true);
    const ab = 35 * D2R;
    QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    const toG = (v) => rig.group.worldToLocal(v.clone());
    // root for trunk tilt th: lowest knee / shin / shoe point at KNEE_LIFT, knees at z = 0
    const place = (th) => {
      TH = th; ROOT = null;
      const p = basePose(0, 0); p.root = { rx: Math.PI / 2 - th };
      const m = rig.measure(p);
      const low = Math.min(m.y.kneeL, m.y.kneeR, m.y.ankleL, m.y.ankleR, m.y.hipL, m.y.hipR);
      rig.setPose(p);
      const kz = (toG(wp('kneeL')).z + toG(wp('kneeR')).z) / 2;
      ROOT = { y: -low + KNEE_LIFT, z: -kz };
      rig.setPose(basePose(0, 0));
      if (Q.get('rep')) console.warn('[bd] low', JSON.stringify({ kL: m.y.kneeL.toFixed(3), aL: m.y.ankleL.toFixed(3), hL: m.y.hipL.toFixed(3) }));
    };
    // trunk tilt where straight-ish arms (elbow ~5 deg) reach the mat with the wrists right under the shoulders
    const need = (UA + FA) * 0.999;
    const reach = (th) => { place(th); const s = toG(wp('shoulderL')); return s.y - WRIST_Y; };
    let lo = -10 * D2R, hi = 25 * D2R;
    for (let i = 0; i < 28; i++) { const mid = (lo + hi) / 2; if (reach(mid) < need) lo = mid; else hi = mid; }
    place((lo + hi) / 2);
    const sL = toG(wp('shoulderL')), sR = toG(wp('shoulderR'));
    const HX = Math.abs(sL.x - sR.x) / 2 + 0.01, HZ = (sL.z + sR.z) / 2;
    HAND = { L: rig.group.localToWorld(V(HX, WRIST_Y, HZ)), R: rig.group.localToWorld(V(-HX, WRIST_Y, HZ)) };
    console.warn('[bd] trunk tilt deg', (TH / D2R).toFixed(1), 'root', JSON.stringify(ROOT), 'hands', HX.toFixed(3), HZ.toFixed(3), 'UA', UA.toFixed(3), 'FA', FA.toFixed(3));
    // mat / framing centre: between the feet (tabletop) and the hands at full reach
    const m0 = rig.measure(basePose(0, 0));
    const zF = Math.min(...Object.values(m0.z));
    CZ = (zF - 0.25 + HZ + 0.7) / 2; mat.position.z = CZ;
    // contact shadows: palms, knees, shins / shoe tops
    const tex = shadowTex(THREE);
    const mk = (kind, S) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      m.rotation.x = -Math.PI / 2; m.renderOrder = 1; m.userData = { kind, S }; scene.add(m); return m;
    };
    SH = [];
    for (const S of ['L', 'R']) SH.push(mk('hand', S), mk('knee', S), mk('shin', S));
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const st = apply(t);
    kit.update();
    rig.group.updateMatrixWorld(true);
    const y0 = rig.group.position.y;
    for (const sh of SH) {
      const { kind, S } = sh.userData;
      const mtl = sh.material;
      if (kind === 'hand') {
        const W = wp('wrist' + S), h = W.y - y0 - WRIST_Y;
        const fwd = S === 'L' ? 0.07 : 0.07;
        sh.position.set(W.x + (S === 'L' ? 0.01 : -0.01), y0 + 0.002, W.z + fwd);
        sh.scale.set(0.13, 0.2, 1); sh.rotation.z = 0;
        mtl.opacity = clamp(1 - h / 0.1) * 0.85;
      } else if (kind === 'knee') {
        const K = wp('knee' + S), h = K.y - y0 - 0.06;
        sh.position.set(K.x, y0 + 0.002, K.z - 0.01); sh.scale.set(0.16, 0.18, 1);
        mtl.opacity = clamp(1 - h / 0.12) * 0.9;
      } else {
        const K = wp('knee' + S), A = wp('ankle' + S);
        const h = Math.max(K.y, A.y) - y0 - 0.07;
        const mid = K.clone().add(A).multiplyScalar(0.5);
        const len = Math.hypot(A.x - K.x, A.z - K.z) + 0.22;
        sh.position.set(mid.x, y0 + 0.0015, mid.z - 0.05); sh.scale.set(0.13, len, 1);
        sh.rotation.z = Math.atan2(A.x - K.x, -(A.z - K.z)) * 0;
        mtl.opacity = clamp(1 - h / 0.1) * 0.75;
      }
    }
    if (Q.get('rep')) {
      const m = rig.measure(st.pose); apply(t);
      const g = (b) => rig.group.worldToLocal(wp(b));
      console.warn('[rep] t', t.toFixed(2), 'kA', st.kA.toFixed(2), 'kB', st.kB.toFixed(2), 'lowY knee', m.y.kneeL.toFixed(3), m.y.kneeR.toFixed(3), 'ank', m.y.ankleL.toFixed(3), m.y.ankleR.toFixed(3), 'wristY', g('wristL').y.toFixed(3), g('wristR').y.toFixed(3), 'wristZ', g('wristL').z.toFixed(3), g('wristR').z.toFixed(3));
    }
    const yaw = parseFloat(Q.get('yaw') || String(-(90 - 12) * D2R)), d = parseFloat(Q.get('d') || '7.6');
    const ty = parseFloat(Q.get('ty') || '0.42'), tz = parseFloat(Q.get('tz') || String(CZ)), cy = parseFloat(Q.get('cy') || '1.65');
    cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
