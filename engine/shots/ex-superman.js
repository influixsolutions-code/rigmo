// App exercise loop: PRONE Y RAISE / upper-back "superman" (app id "superman"). Legs stay down (beginner version).
// Seamless LOOP = 2 reps x REP s (frame(LOOP) == frame(0)). Per rep: blades set + lift 0.9 s, hold 0.9 s, lower 1.0 s,
// rest on the mat 0.2 s. Reference: app/ex-ref/superman/REF.md (EHA prone Y raise, E3 Rehab prone Y thumbs up, Renovo side).
//   rest: face down, arms in a Y (~45 deg from the head line), thumbs up, pinky edge of the fists on the mat, forehead
//         hovering ~1-2 cm, chest / belly / pelvis / thighs / knees / shins / tops of the feet on the mat;
//   top:  thoracic extension ~12 deg (sternum ~5 cm up), arms lifted with the hands ~16 cm off the mat, thumbs to the
//         ceiling, head moves with the chest (gaze down), lower ribs / hips / legs stay down and do not move.
// Arms: the upper-arm frame is built from a direction + "thumb up" vector in the chest frame and converted to the
// shoulder's Euler (so rig.measure sees it too); the lift angle is solved per frame so the hand height follows the curve.
// Floor: root y fixed (pelvis/legs never move); FLOOR_LIFT keeps the joggers/shoes ON the mat (measure() samples the body).
// Render through the frame scene (t-shot only runs 1.6 s):
//   node render.mjs --scene ex-superman --stills 0,0.9,1.8 --out out/ex-superman/s1
//   node render.mjs --scene ex-superman --from 0 --to 6 --out out/ex-superman/loop.mp4
// Debug: &t=<s> fixed loop time · &a=<0..1>&c=<0..1> fixed arm / chest lift · &yaw= &cy= &d= &ty= &tz= camera · &rep=1 log
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const D2R = Math.PI / 180;
const REP = 3.0, LOOP = 2 * REP;
let THREE, r, scene, cam, rig, kit, Q, matTop, Q0 = {}, QARM = {}, ROOTY = 0, ROOTZ = 0, SH = [], blob;
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);

let FLOOR_LIFT = 0.022;          // cloth (joggers / shoes) is thicker than the sampled body skin
let CH_EXT = 12 * D2R, SP_EXT = 4 * D2R, NECK_EXT = 3 * D2R; // top: thoracic extension split chest/spine, neck a touch
let Y_ANG = 48 * D2R;            // arms 45 deg out from the head line (Y)
let HAND0 = 0.004, HAND1 = 0.16; // lowest hand point above the mat: rest / top
let ANK = 0.9, HX = 0;           // ankle plantarflexion / hip flexion: solved in init so knees + shoe toes rest on the mat

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
// loop time -> { a: arm lift 0..1, c: chest lift 0..1 }. Arms lead (blades set, hands leave the mat first), chest follows.
function phase(t) {
  const u = ((t % REP) + REP) % REP;
  if (u < 0.9) return { a: sine(u / 0.9), c: sine((u - 0.15) / 0.75) };
  if (u < 1.8) return { a: 1, c: 1 };
  if (u < 2.8) return { a: 1 - sine((u - 1.8) / 1.0), c: 1 - sine((u - 1.8) / 0.85) };
  return { a: 0, c: 0 };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
// upper-arm Euler for setPose: arm direction from the Y angle and the lift lam (rad, + = toward the back / ceiling),
// in the chest frame (x = left, y = head, z = front); the thumb side (+z of the arm frame) points to the back.
function armEuler(S, lam) {
  const sx = S === 'L' ? 1 : -1;
  const dir = V(sx * Math.cos(lam) * Math.sin(Y_ANG), Math.cos(lam) * Math.cos(Y_ANG), -Math.sin(lam)).normalize();
  const y = dir.clone().negate();
  const z = V(0, 0, -1); z.sub(y.clone().multiplyScalar(z.dot(y))).normalize();
  const tw = qn('tw', 0) * D2R; if (tw) z.applyAxisAngle(y, sx * tw);
  const x = new THREE.Vector3().crossVectors(y, z).normalize();
  const qL = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).multiply(QARM[S].clone().invert());
  const E = new THREE.Euler().setFromQuaternion(qL.multiply(Q0[S].clone().invert()), 'XYZ');
  return [E.x, E.y, E.z];
}

function bodyPose(c) {
  return {
    root: { rx: Math.PI / 2, y: ROOTY, z: ROOTZ },
    hips: [0, 0, 0], spine: [-SP_EXT * c, 0, 0], chest: [-CH_EXT * c, 0, 0],
    neck: [lerp(qn('n0', 0.06), -NECK_EXT, c), 0, 0], head: [qn('h0', 0.0), 0, 0],
    hipL: [HX, 0, 0.05], hipR: [HX, 0, -0.05], kneeL: [qn('kx', 0.06), 0, 0], kneeR: [qn('kx', 0.06), 0, 0],
    ankleL: [ANK, 0, -0.05], ankleR: [ANK, 0, 0.05],
    elbowL: [0.1, 0, 0], elbowR: [0.1, 0, 0], wristL: [0, 0, 0], wristR: [0, 0, 0],
    handL: [0.95, 0.95, 0.0], handR: [0.95, 0.95, 0.0],
  };
}
const lowHand = (m) => Math.min(m.y.wristL, m.y.wristR);
// full pose: chest lift c, arm lift a; the arm lift angle is solved so the fists' lowest point is at the target height
function poseAt(a, c) {
  const p = bodyPose(c), target = lerp(HAND0, HAND1, a);
  const f = (lam) => { p.shoulderL = armEuler('L', lam); p.shoulderR = armEuler('R', lam); return lowHand(rig.measure(p)) - target; };
  let lo = -40 * D2R, hi = 60 * D2R, flo = f(lo);
  for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
  const lam = (lo + hi) / 2; p.shoulderL = armEuler('L', lam); p.shoulderR = armEuler('R', lam); p.lam = lam;
  return p;
}

function blobTex() { // soft radial contact shadow (data texture: the canvas gradient came out much too faint)
  const N = 128, d = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const r = Math.hypot(x - N / 2 + 0.5, y - N / 2 + 0.5) / (N / 2), k = Math.max(0, 1 - r), o = (y * N + x) * 4;
    d[o] = 0; d[o + 1] = 1; d[o + 2] = 4; // linear values (sRGB output brightens them) d[o + 3] = Math.round(255 * k * k * (3 - 2 * k));
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
function addBlob(name) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    uniforms: { opacity: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float opacity; varying vec2 vUv; void main(){ float k = clamp(1.0 - length(vUv * 2.0 - 1.0), 0.0, 1.0); gl_FragColor = vec4(0.0, 0.004, 0.02, opacity * k * k * (3.0 - 2.0 * k)); }',
  }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = 3; m.name = name; scene.add(m); SH.push(m); return m;
}
const wp = (b) => rig.bones[b].getWorldPosition(V());

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    FLOOR_LIFT = qn('fl', FLOOR_LIFT); CH_EXT = qn('ch', CH_EXT / D2R) * D2R; SP_EXT = qn('sp', SP_EXT / D2R) * D2R;
    NECK_EXT = qn('ne', NECK_EXT / D2R) * D2R; Y_ANG = qn('ya', Y_ANG / D2R) * D2R; HAND1 = qn('h1', HAND1);
    // app background: navy with one soft blue radial glow behind the subject
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 50%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    // camera on +x / +z (head end, Rig's left side): key from the camera side, rim from behind the feet
    kit.key.position.set(2.6, 3.4, 3.0); kit.rim.position.set(-3.2, 1.6, -2.4);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 1.6, l: 2.45, color: '#2B3A63' });
    scene.add(mat); matTop = mat.userData.top; rig.group.position.y = matTop;
    // shoulder rest offset (bind frame is world aligned, so the rest quaternion is the offset) and the arm bind twist
    rig.setPose({});
    for (const S of ['L', 'R']) Q0[S] = rig.bones['shoulder' + S].quaternion.clone();
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    // root: pelvis / legs / chest on the mat (+ cloth lift), body centred on the mat (head end at +z)
    ROOTY = 0; ROOTZ = 0;
    { // legs: hip flexion so the knees touch at the pelvis level, ankle so the shoe toes touch at the knee level
      const lowT = (m) => Math.min(m.y.hips, m.y.chest, m.y.spine);
      const bis = (f, lo, hi) => { let flo = f(lo); for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; } return (lo + hi) / 2; };
      const solveAnk = () => { ANK = bis((a) => { ANK = a; const m = rig.measure(bodyPose(0)); return Math.min(m.y.ankleL, m.y.ankleR) - Math.min(m.y.kneeL, m.y.kneeR) - qn('ad', 0.0); }, 0.2, 1.7); };
      if (Q.get('hx') != null) HX = qn('hx', 0); else HX = bis((h) => { HX = h; solveAnk(); const m = rig.measure(bodyPose(0)); return Math.min(m.y.kneeL, m.y.kneeR) - lowT(m) - qn('kd', 0.0); }, -0.25, 0.1);
      if (Q.get('ank') != null) ANK = qn('ank', ANK); else solveAnk();
      console.warn('[sm] legs hipflex deg', (-HX / D2R).toFixed(1), 'ankle', (ANK / D2R).toFixed(1));
    }
    const p0 = poseAt(0, 0), m0 = rig.measure(p0);
    const LEGS = ['hips', 'spine', 'chest', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR'];
    ROOTY = FLOOR_LIFT - Math.min(...LEGS.map((j) => m0.y[j]));
    const zs = Object.keys(m0.z), zMin = Math.min(...zs.map((j) => m0.z[j])), zMax = Math.max(...zs.map((j) => m0.zMax[j]));
    ROOTZ = -(zMin + zMax) / 2;
    mat.position.z = 0;
    this.span = [zMin + ROOTZ, zMax + ROOTZ];
    // contact shadows: fixed ones (pelvis, thighs, knees, feet), chest + fists fade as they leave the mat
    blob = blobTex();
    for (const n of ['pelvis', 'thighL', 'thighR', 'kneeL', 'kneeR', 'footL', 'footR', 'chest', 'fistL', 'fistR', 'head', 'armL', 'armR']) addBlob(n);
    if (Q.get('rep')) {
      const rep = (p) => { const m = rig.measure(p); return ['head', 'neck', 'chest', 'spine', 'hips', 'hipL', 'kneeL', 'ankleL', 'wristL', 'elbowL'].map((j) => `${j}:${m.y[j].toFixed(3)}`).join(' '); };
      const pr = poseAt(0, 0), pt = poseAt(1, 1);
      console.warn('[sm] root', ROOTY.toFixed(3), ROOTZ.toFixed(3), 'span', this.span.map((v) => v.toFixed(2)).join('..'));
      console.warn('[sm] rest', rep(pr), 'lam', (pr.lam / D2R).toFixed(1));
      console.warn('[sm] top ', rep(pt), 'lam', (pt.lam / D2R).toFixed(1));
    }
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    let { a, c } = phase(t);
    if (Q.get('a') != null) a = parseFloat(Q.get('a'));
    if (Q.get('c') != null) c = parseFloat(Q.get('c'));
    const p = poseAt(a, c);
    rig.setPose(p);
    kit.update();
    rig.group.updateMatrixWorld(true);
    // shadows (world space on the mat top)
    const y0 = matTop + qn('sy', 0.006);
    const put = (n, P, sx, sz, op, rot = 0) => { const m = SH.find((s) => s.name === n); m.position.set(P.x, y0, P.z); m.scale.set(sx, sz, 1); m.rotation.z = rot; m.material.uniforms.opacity.value = op * qn('so', 1); if (Q.get('sdbg')) { m.scale.set(0.5, 0.5, 1); m.material.uniforms.opacity.value = 1; if (Q.get('sdbg') === '3') { m.material.map = null; m.material.color.set('#000000'); m.material.opacity = 0.8; m.material.needsUpdate = true; }
      if (Q.get('sdbg') === '2') { m.material.map = null; m.material.color.set('#000000'); m.material.needsUpdate = true; } } };
    const mid = (A, B, k = 0.5) => A.clone().lerp(B, k);
    const hL = wp('hipL'), hR = wp('hipR'), kL = wp('kneeL'), kR = wp('kneeR'), aL = wp('ankleL'), aR = wp('ankleR');
    put('pelvis', mid(hL, hR), 0.34, 0.26, 0.7);
    put('thighL', mid(hL, kL, 0.55), 0.14, 0.36, 0.55); put('thighR', mid(hR, kR, 0.55), 0.14, 0.36, 0.55);
    put('kneeL', kL, 0.12, 0.14, 0.6); put('kneeR', kR, 0.12, 0.14, 0.6);
    put('footL', mid(aL, kL, -0.25), 0.11, 0.22, 0.6); put('footR', mid(aR, kR, -0.25), 0.11, 0.22, 0.6);
    const ch = mid(wp('chest'), wp('neck'), 0.4);
    put('chest', ch, 0.36 + 0.1 * c, 0.3 + 0.08 * c, 0.65 - 0.4 * c);
    const hd = wp('head'); put('head', hd, 0.2 + 0.06 * c, 0.22 + 0.06 * c, 0.4 - 0.22 * c);
    for (const S of ['L', 'R']) {
      const w = wp('wrist' + S), e = wp('elbow' + S), f = w.clone().add(w.clone().sub(e).setLength(0.06));
      const h = Math.max(0, f.y - matTop);
      // lifted parts throw a soft shadow a little away from the key light (key: +x +z, high)
      const off = (P, hh) => V(P.x - 0.35 * hh, P.y, P.z - 0.25 * hh);
      put('fist' + S, off(f, h), 0.13 + h * 0.6, 0.17 + h * 0.6, 0.7 * Math.exp(-h / 0.22));
      const sh = wp('shoulder' + S), am = mid(sh, w, 0.55), ha = Math.max(0, am.y - matTop - 0.03);
      const ang = Math.atan2(w.x - sh.x, w.z - sh.z), len = Math.hypot(w.x - sh.x, w.z - sh.z);
      put('arm' + S, off(am, ha), 0.09 + ha * 0.5, len * 0.95, 0.5 * Math.exp(-ha / 0.25), ang);
    }
    if (Q.get('rep')) console.warn('[t] fistL', wp('wristL').toArray().map((v) => v.toFixed(2)).join(','), 'chest', wp('chest').toArray().map((v) => v.toFixed(2)).join(','), '[t]', t.toFixed(2), 'a', a.toFixed(2), 'c', c.toFixed(2), 'lam', (p.lam / D2R).toFixed(1));
    const cz = (this.span[0] + this.span[1]) / 2;
    // v5: lower (~22 deg) and closer so the chest + hands visibly leave the mat (was 50 deg yaw, ~29 deg el, d 7.8)
    const yaw = qn('yaw', 43 * D2R), d = qn('d', 7.0), ty = qn('ty', 0.1), tz = qn('tz', cz + 0.3), cy = qn('cy', 2.9);
    const tx = qn('tx', 0); cam.position.set(Math.sin(yaw) * d + tx, cy, Math.cos(yaw) * d + tz); cam.lookAt(tx, ty, tz);
    r.render(scene, cam);
  },
};
