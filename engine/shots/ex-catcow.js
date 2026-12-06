// App exercise loop: CAT-COW on all fours (app id "catcow"). One slow breathing rep, LOOP = 5.0 s, frame(5) == frame(0).
// Reference (app/ex-ref/catcow/REF.md, PocketPhysio side view + E3 segmental + Dr. Jo):
//   0.0 neutral tabletop -> 0.4-1.3 roll into cow (inhale) -> hold -> 1.9-2.5 through neutral -> 2.5-3.5 roll into cat
//   (exhale) -> hold -> 4.0-4.6 back to neutral. Segmental: pelvis leads, lumbar / thoracic / head follow DLY s apart,
//   head last (so the head reaches neutral at ~5.0 s).
// Motion model: per frame the spine drivers (pelvis tilt, lumbar, thoracic, neck, head) are set by eased curves.
//   - thighs stay world-vertical (hip flexion = -90 deg - pelvis tilt), knees ~90, shoe tops flat: shins/feet never move;
//   - the root is re-solved every frame so the knee joints stay on one fixed point (no sliding / sinking);
//   - a small correction on the thoracic bone keeps the shoulder height constant (arms stay straight, hands planted);
//   - arms by 2-bone IK onto FIXED hand points under the shoulders (palms flat, fingers forward).
// Cloth: rig.measure() samples the body skin; joggers / shoes are ~2 cm thicker -> KNEE_LIFT so the cloth rests ON the mat.
//   node render.mjs --scene ex-catcow --stills 0,1.5,3.8 --out out/ex-catcow/s1
//   node render.mjs --scene ex-catcow --from 0 --to 5 --out out/ex-catcow/loop.mp4
// Debug: &t=<s> fixed time · &s=<-1..1> fixed phase (-1 cat, +1 cow) · &yaw= &d= &cy= &ty= &tz= camera · &rep=1 logs
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const D2R = Math.PI / 180, LOOP = 5.0, DLY = 0.12;
let THREE, r, scene, cam, rig, kit, Q, matTop = 0;
let QARM = null, UA = 0.29, FA = 0.255, HAND = null, K0 = null, S0Y = 0, TILT = 0, D0 = 0;
let SHADOWS = [], LASTC = 0;
let KNEE_LIFT = 0.002, KNEE = 90 * D2R, ANK = 54 * D2R, HAB = 0.035, NECK0 = 0.15;
const KNEE_Z = -0.36;
const WRIST_Y = 0.028;
let FDN = 0.16;   // fingers pitched down so the whole palm and the fingers rest on the mat

const ease = (k) => { k = clamp(k); return k * k * (3 - 2 * k); };
// base phase: 0 neutral, +1 cow, -1 cat (pelvis timing; the other segments read it DLY*i later)
function phase(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  if (t < 0.4) return 0;
  if (t < 1.3) return ease((t - 0.4) / 0.9);
  if (t < 1.9) return 1;
  if (t < 2.5) return 1 - ease((t - 1.9) / 0.6);
  if (t < 3.5) return -ease((t - 2.5) / 1.0);
  if (t < 4.0) return -1;
  if (t < 4.6) return -1 + ease((t - 4.0) / 0.6);
  return 0;
}
// segment value for phase s: cow amplitude for s>0, cat amplitude for s<0 (radians)
const seg = (s, cow, cat) => (s >= 0 ? s * cow : -s * cat) * D2R;
// rig convention: +x on hips / spine / chest / neck / head = flexion (toward the belly, which faces the floor)
const AMP = {
  pel: [20, -16],     // pelvis: cow anterior (tailbone up), cat posterior (tuck)
  lum: [-12, 4],     // lumbar: cow extension (belly drops), cat flexion (round up)
  tho: [-4, 10],      // thoracic (before the shoulder-height correction)
  nek: [-11, 18],     // neck: cow look slightly ahead, cat chin toward chest
  hed: [-12, 8],
};

function drivers(t) {
  const s = (k) => (Q.get('s') != null ? parseFloat(Q.get('s')) : phase(t - k * DLY));
  return {
    pel: seg(s(0), ...AMP.pel), lum: seg(s(1), ...AMP.lum), tho: seg(s(2), ...AMP.tho),
    nek: seg(s(3), ...AMP.nek), hed: seg(s(3.4), ...AMP.hed), s0: s(0),
  };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());

function rawPose(d, c) {
  const P = TILT + d.pel;  // pelvis world tilt (TILT: whole-trunk slope solved in init so the arms fit)
  return {
    root: { rx: Math.PI / 2, x: 0, y: 0, z: 0 },
    hips: [P, 0, 0], spine: [d.lum, 0, 0], chest: [d.tho + c, 0, 0],
    neck: [NECK0 + d.nek, 0, 0], head: [-0.02 + d.hed, 0, 0],
    hipL: [-Math.PI / 2 - P, 0, HAB], hipR: [-Math.PI / 2 - P, 0, -HAB],
    kneeL: [KNEE, 0, 0], kneeR: [KNEE, 0, 0],
    ankleL: [ANK, 0, -0.03], ankleR: [ANK, 0, 0.03],
    handL: [0.04, 0.03, 0.1], handR: [0.04, 0.03, 0.1],
  };
}
// sets the pose with the knees on K0; returns the mean shoulder height (group space)
function place(pose) {
  rig.setPose(pose); rig.group.updateMatrixWorld(true);
  const kL = toGroup(wp('kneeL')), kR = toGroup(wp('kneeR'));
  pose.root.y = K0.y - (kL.y + kR.y) / 2; pose.root.z = K0.z - (kL.z + kR.z) / 2;
  rig.setPose(pose); rig.group.updateMatrixWorld(true);
  // before the hands are set: shoulder height; after: shoulder -> hand distance (straight arms, palms stay down)
  if (!HAND) return (toGroup(wp('shoulderL')).y + toGroup(wp('shoulderR')).y) / 2;
  return (wp('shoulderL').distanceTo(HAND.L) + wp('shoulderR').distanceTo(HAND.R)) / 2;
}
function solvePose(d) {
  let lo = -0.8, hi = 0.8, pose;
  for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; pose = rawPose(d, m); if (place(pose) > (HAND ? D0 : S0Y)) lo = m; else hi = m; }
  pose = rawPose(d, (lo + hi) / 2); place(pose); LASTC = (lo + hi) / 2;
  return pose;
}

function quatFromAxes(x, y, z) { return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw)); bone.updateMatrixWorld(true);
}
// 2-bone IK (same as ex-knees): shoulder -> elbow -> wrist onto T, elbow toward pole, palm flat, fingers forward
function solveArm(S, T, pole, sx) {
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
  const fwd = V(sx * 0.12, -FDN, 1).normalize();
  const xH = V(0, sx, 0), yH = fwd.clone().negate(), zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, d, Sp };
}
// elbows point back (pit forward) and a touch out: straight arms, soft lock
const POLE = (sx) => V(sx * 0.25, 0, -1).normalize();
const arms = () => { const o = {}; for (const [S, sx] of [['L', 1], ['R', -1]]) o[S] = solveArm(S, HAND[S], POLE(sx), sx); return o; };

function blobTex(a0) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, `rgba(2,6,20,${a0})`); gr.addColorStop(0.5, `rgba(2,6,20,${a0 * 0.55})`); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    if (Q.get('fdn') != null) FDN = parseFloat(Q.get('fdn'));
    for (const k of ['kl', 'kn', 'an', 'hab', 'n0']) if (Q.get(k) != null) {
      const v = parseFloat(Q.get(k));
      if (k === 'kl') KNEE_LIFT = v; if (k === 'kn') KNEE = v * D2R; if (k === 'an') ANK = v * D2R; if (k === 'hab') HAB = v; if (k === 'n0') NECK0 = v;
    }
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene();
    const cv = document.createElement('canvas'); cv.width = 540; cv.height = 960;
    const g = cv.getContext('2d'); g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, 540, 960);
    const gr = g.createRadialGradient(270, 440, 0, 270, 440, 420);
    gr.addColorStop(0, 'rgba(46,96,190,0.42)'); gr.addColorStop(0.5, 'rgba(30,70,160,0.16)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 540, 960);
    const bg = new THREE.CanvasTexture(cv); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg;
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    kit.shadow.visible = false;   // own contact shadows below
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 2.0, color: '#2B3A63' }); mat.position.z = -0.12; scene.add(mat);
    matTop = mat.userData.top; rig.group.position.y = matTop; rig.group.updateMatrixWorld(true);
    const ab = 35 * D2R;
    QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    const N = { pel: 0, lum: 0, tho: 0, nek: 0, hed: 0 };
    // knee point: neutral pose, lowest thigh / knee / shin / foot skin on the floor + KNEE_LIFT (cloth / shoe thickness)
    const ground = () => {
      const p = rawPose(N, 0); const m = rig.measure(p);
      const low = Math.min(m.y.kneeL, m.y.kneeR, m.y.ankleL, m.y.ankleR, m.y.hipL, m.y.hipR);
      p.root.y = -low + KNEE_LIFT; rig.setPose(p); rig.group.updateMatrixWorld(true);
      const kL = toGroup(wp('kneeL')), kR = toGroup(wp('kneeR'));
      K0 = V(0, (kL.y + kR.y) / 2, KNEE_Z);
      return { kneeLow: m.y.kneeL, ankLow: m.y.ankleL, low };
    };
    // trunk slope TILT so the straight arms (elbow ~4 deg) reach the mat with the wrists under the shoulders
    const need = (UA + FA) * 0.9993;
    const fit = (tl) => { TILT = tl; ground(); place(rawPose(N, 0)); const s = toGroup(wp('shoulderL')); return s.y - WRIST_Y; };
    let lo = -0.4, hi = 0.4;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (fit(m) > need) lo = m; else hi = m; }
    TILT = (lo + hi) / 2; const gi = ground();
    S0Y = place(rawPose(N, 0));
    const sL = toGroup(wp('shoulderL')), sR = toGroup(wp('shoulderR'));
    const HX = Math.abs(sL.x - sR.x) / 2 + 0.025, HZ = (sL.z + sR.z) / 2 + 0.015;
    HAND = { L: rig.group.localToWorld(V(HX, WRIST_Y, HZ)), R: rig.group.localToWorld(V(-HX, WRIST_Y, HZ)) };
    D0 = place(rawPose(N, 0));
    console.warn('[catcow] TILT deg', (TILT / D2R).toFixed(1), 'S0Y', S0Y.toFixed(3), 'K0', K0.toArray().map((x) => x.toFixed(3)).join(','), 'hands', HX.toFixed(3), HZ.toFixed(3), 'ground', JSON.stringify(gi));
    // soft contact shadows: hands, knees, shins, shoe tops
    const tex = blobTex(0.85), texS = blobTex(0.55);
    const add = (tx, sx, sz, x, z, rot = 0) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      m.rotation.set(-Math.PI / 2, 0, rot); m.scale.set(sx, sz, 1); m.position.set(x, matTop + 0.002, z); m.renderOrder = 1; scene.add(m); SHADOWS.push(m); return m;
    };
    place(rawPose(N, 0)); rig.group.updateMatrixWorld(true);
    for (const S of ['L', 'R']) {
      const sg = S === 'L' ? 1 : -1, k = wp('knee' + S), a = wp('ankle' + S), h = HAND[S];
      add(tex, 0.12, 0.2, h.x + sg * 0.01, h.z + 0.05);
      add(tex, 0.13, 0.15, k.x, k.z - 0.01);
      add(texS, 0.11, Math.abs(k.z - a.z) + 0.1, (k.x + a.x) / 2, (k.z + a.z) / 2);
      add(tex, 0.11, 0.2, a.x, a.z - 0.08);
    }
    cam.position.set(3, 0.6, 3); cam.lookAt(0, 0.3, 0);
    kit.prewarm(r, cam);
    // optional handles for host scenes (reel07): rig / scene / renderer; frame() calls this.camHook(cam) before rendering if set
    this.rig = rig; this.scene = scene; this.renderer = r; this.kit = kit;
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : ((lt % LOOP) + LOOP) % LOOP;
    const d = drivers(t);
    solvePose(d);
    const A = arms();
    kit.update();
    if (Q.get('rep')) {
      const el = (S) => { const s = A[S].Sp, e = A[S].E, w = wp('wrist' + S); return (180 - s.clone().sub(e).angleTo(w.clone().sub(e)) / D2R).toFixed(0); };
      const wrErr = (S) => wp('wrist' + S).distanceTo(HAND[S]).toFixed(3);
      const back = ['hips', 'spine', 'chest', 'neck', 'head'].map((b) => toGroup(wp(b)).y.toFixed(3)).join(',');
      console.warn('[rep] t', t.toFixed(2), 's', d.s0.toFixed(2), 'c', (LASTC / D2R).toFixed(1), 'elbow', el('L'), el('R'), 'wristErr', wrErr('L'), wrErr('R'), 'boneY', back);
    }
    const yaw = parseFloat(Q.get('yaw') || String(78 * D2R)), dist = parseFloat(Q.get('d') || '5.8');
    const ty = parseFloat(Q.get('ty') || '0.32'), cy = parseFloat(Q.get('cy') || '1.55'), tz = parseFloat(Q.get('tz') || '-0.22');
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (this.camHook) this.camHook(cam);
    r.render(scene, cam);
  },
};
