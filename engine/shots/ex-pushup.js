// App exercise loop: FULL PUSH-UP ("pushup"), the progression after the knee push-up ("knees").
// 2 reps x 2.5 s = 5 s seamless loop (frame(5) == frame(0)). Tempo per rep: 1.2 s down, 0.2 s pause, 0.8 s up, 0.3 s top.
// Render (scene wrapper scenes/ex-pushup.js, because t-shot only runs 1.6 s):
//   node render.mjs --scene ex-pushup --stills 0,0.6,1.2,1.9 --out out/ex-pushup/s1
//   node render.mjs --scene ex-pushup --from 0 --to 5 --out out/ex-pushup/loop.mp4
// Reference (app/ex-ref/pushup/REF.md: NASM, ACE, E3 Rehab, Hinge Health): high plank on the balls of the feet, one straight
// line heel-hip-shoulder-head, trunk ~20-24 deg above the floor at the top with the arms vertical (wrists under the
// shoulders), ~4-6 deg at the bottom with the chest 3-5 cm off the mat, elbows back ~45 deg, forearms near vertical.
// Motion model (same arm path as ex-knees): the whole straight body rotates about the toes. Every frame the shoe tips are
// re-solved from the real shoe mesh (lowest vertex) so the balls of the feet stay on one spot on the mat (no sinking or
// sliding); the arms are a 2-bone IK onto fixed palm targets.
// Debug query: &yaw= &d= &cy= &ty= &tz= camera · &p=<0..1> fixed depth · &rep=1 logs contacts (shoe / palm / knee / hip /
// chest clearance from the real pants + shoe meshes) · &side=1 pure side view.
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

let THREE, r, scene, cam, rig, kit, Q, matTop = 0;
let QARM = null, UA = 0.29, FA = 0.255, TOP = 0, BOT = 0, HAND = null;
let SHOES = null, BLOBS = [], BODYSH = null;
const D2R = Math.PI / 180;
const TOE_Z = -1.0;          // where the balls of the feet rest on the mat (group z)
const TOE_LIFT = 0.002;      // shoe mesh is real geometry (no cloth offset needed), tiny gap against z-fighting
const CHEST_GAP = 0.04, BOT_MIN = -12 * D2R, REP = 2.5, LOOP = 5.0;
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);

// depth 0 = top (arms long), 1 = bottom (chest hovering)
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
function depth(t) {
  const u = ((t % REP) + REP) % REP;
  if (u < 1.2) return sine(u / 1.2);
  if (u < 1.4) return 1;
  if (u < 2.2) return 1 - sine((u - 1.4) / 0.8);
  return 0;
}

// straight plank: hips ~2 deg flexed (no sag, no pike), knees locked, ankles a little dorsiflexed (heels drift back)
function basePose(th, p) {
  const hipF = qn('hf', 0.035);
  const ank = lerp(qn('at', -0.38), qn('ab', -0.46), p);
  return {
    root: { rx: Math.PI / 2 - th },
    hips: [0, 0, 0], spine: [qn('sp', 0.0), 0, 0], chest: [0.0, 0, 0],
    neck: [lerp(qn('nt', -0.55), qn('nb', -0.7), p), 0, 0], head: [lerp(qn('ht', -0.2), qn('hb', -0.3), p), 0, 0],
    hipL: [-hipF, 0, 0.035], hipR: [-hipF, 0, -0.035],
    kneeL: [0.02, 0, 0], kneeR: [0.02, 0, 0],
    ankleL: [ank, 0, -0.03], ankleR: [ank, 0, 0.03],
    handL: [0.04, 0.03, 0.1], handR: [0.04, 0.03, 0.1],
  };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());

// lowest shoe vertex (group space) of both shoes, from the real shoe geometry
function shoeLow() {
  rig.group.updateMatrixWorld(true);
  const gi = new THREE.Matrix4().copy(rig.group.matrixWorld).invert();
  let best = null;
  for (const s of SHOES) {
    const m = new THREE.Matrix4().multiplyMatrices(gi, s.mesh.matrixWorld);
    const pos = s.mesh.geometry.attributes.position, v = V();
    for (let i = 0; i < pos.count; i += 2) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      if (!best || v.y < best.y) best = v.clone();
    }
  }
  return best;
}

// sets the pose so the shoe tips rest on the mat at z = TOE_Z
function placePose(th, p) {
  const pose = basePose(th, p);
  pose.root.y = 0; pose.root.z = 0;
  rig.setPose(pose);
  const lo = shoeLow();
  pose.root.y = -lo.y + TOE_LIFT; pose.root.z = TOE_Z - lo.z;
  rig.setPose(pose);
  return pose;
}

function quatFromAxes(x, y, z) {
  const m = new THREE.Matrix4().makeBasis(x, y, z);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}

// 2-bone IK (as ex-knees): shoulder -> elbow -> wrist onto target T (world), elbow toward pole; palm flat, fingers forward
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
  const fwd = V(sx * 0.16, 0, 1).normalize();
  const xH = V(0, sx, 0), yH = fwd.clone().negate(), zH = new THREE.Vector3().crossVectors(xH, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH, yH, zH));
  return { E, d };
}

const WRIST_Y = 0.028;     // wrist joint height above the mat when the palm is flat (as ex-knees)
let POLE_X = 0.5;          // elbows back ~45 deg to the torso
const POLE = (sx, p) => V(sx * POLE_X, lerp(0.15, qn('py', 1.3), p), -1).normalize();
function armsFor(p) {
  const out = {};
  for (const [S, sx] of [['L', 1], ['R', -1]]) out[S] = solveArm(S, HAND[S], POLE(sx, p), sx);
  return out;
}

// lowest point of the pants mesh near a joint (group space): knees / hips clearance incl. the cloth
function clothLow(js) {
  const pm = rig.meshes.pants, pos = pm.geometry.attributes.position, sk = pm.geometry.attributes.skinIndex, sw = pm.geometry.attributes.skinWeight;
  const ids = js.map((j) => rig.skeleton.bones.indexOf(rig.bones[j]));
  rig.group.updateMatrixWorld(true);
  const gi = new THREE.Matrix4().copy(rig.group.matrixWorld).invert();
  let mn = 1e9; const v = V();
  for (let i = 0; i < pos.count; i += 3) {
    let w = 0; for (let k = 0; k < 4; k++) if (ids.includes(sk.getComponent(i, k))) w += sw.getComponent(i, k);
    if (w < 0.5) continue;
    pm.getVertexPosition(i, v); v.applyMatrix4(pm.matrixWorld).applyMatrix4(gi);
    if (v.y < mn) mn = v.y;
  }
  return mn;
}

function blobTex(a0, a1) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, `rgba(2,6,20,${a0})`); gr.addColorStop(0.55, `rgba(2,6,20,${a1})`); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}
// long soft capsule for the body shadow (a radial blob fades out exactly where it should read: beside the trunk and legs)
function capsuleTex() {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 512;
  const g = cv.getContext('2d'); g.filter = 'blur(14px)'; g.fillStyle = 'rgba(2,6,20,0.85)';
  g.beginPath(); g.roundRect(30, 40, 68, 432, 34); g.fill();
  return new THREE.CanvasTexture(cv);
}
function blob(tex) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  if (Q.get('shdbg')) { m.material.map = null; m.material.color.set('#ff0000'); }
  m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); return m;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene();
    // app background: navy + one soft blue radial glow (same as the other moves)
    const cv = document.createElement('canvas'); cv.width = 540; cv.height = 960;
    const g = cv.getContext('2d'); g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, 540, 960);
    const gr = g.createRadialGradient(270, 420, 0, 270, 420, 420);
    gr.addColorStop(0, 'rgba(46,96,190,0.42)'); gr.addColorStop(0.5, 'rgba(30,70,160,0.16)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 540, 960);
    const bg = new THREE.CanvasTexture(cv); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg;
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    kit.shadow.visible = false;   // replaced by our own body + contact shadows
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.74, l: 2.15, color: '#2B3A63' }); mat.position.z = -0.12; scene.add(mat);
    matTop = mat.userData.top; rig.group.position.y = matTop;
    rig.group.updateMatrixWorld(true);
    SHOES = ['L', 'R'].map((S) => ({ S, mesh: rig.bones['ankle' + S].children.find((c) => c.isMesh && c.material === rig.materials.shoe) }));
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    // top: trunk angle where the arms are straight (elbow ~4 deg, soft lock) with the wrists under the shoulders
    const HFWD = qn('hfwd', 0.0), HOUT = qn('hout', 0.09);
    const reach = (th) => { placePose(th, 0); const s = toGroup(wp('shoulderL')); return Math.hypot(s.y - WRIST_Y, HFWD, HOUT); };
    const need = (UA + FA) * 0.9993;
    let lo = 8 * D2R, hi = 45 * D2R;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (reach(mid) < need) lo = mid; else hi = mid; }
    TOP = (lo + hi) / 2;
    placePose(TOP, 0);
    const sL = toGroup(wp('shoulderL')), sR = toGroup(wp('shoulderR'));
    const HZ = (sL.z + sR.z) / 2 + HFWD, HX = Math.abs(sL.x - sR.x) / 2 + HOUT;
    HAND = { L: rig.group.localToWorld(V(HX, WRIST_Y, HZ)), R: rig.group.localToWorld(V(-HX, WRIST_Y, HZ)) };
    // bottom: trunk angle where the lowest chest / face point hovers CHEST_GAP above the mat
    const chestLow = (th) => { const pose = placePose(th, 1); const m = rig.measure(pose); rig.setPose(pose); return Math.min(m.y.chest, m.y.neck, m.y.head); };
    lo = BOT_MIN; hi = TOP;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (chestLow(mid) < CHEST_GAP) lo = mid; else hi = mid; }
    const thChest = (lo + hi) / 2;
    // the cartoon chest is deep, so the chest-gap bottom bends the elbows far past 90: stop at an elbow flex of EL_BOT
    // (ref 90-100) unless the chest would come closer than CHEST_GAP
    const elbowAt = (th) => { placePose(th, 1); const d = Math.min(wp('shoulderL').distanceTo(HAND.L), UA + FA); return 180 - Math.acos(clamp((UA * UA + FA * FA - d * d) / (2 * UA * FA), -1, 1)) / D2R; };
    const EL_BOT = qn('elb', 140);
    lo = BOT_MIN; hi = TOP;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (elbowAt(mid) > EL_BOT) lo = mid; else hi = mid; }
    BOT = Math.max((lo + hi) / 2, thChest);
    console.warn('[pushup] top deg', (TOP / D2R).toFixed(1), 'bottom deg', (BOT / D2R).toFixed(1), 'chest gap', chestLow(BOT).toFixed(3), 'elbow', elbowAt(BOT).toFixed(0), 'hands', HX.toFixed(3), HZ.toFixed(3));
    // shadows: one long soft body shadow (darker as the body lowers) + contact blobs under the palms and the shoe tips
    BODYSH = blob(capsuleTex());
    const tC = blobTex(0.95, 0.6);
    BLOBS = ['L', 'R', 'fL', 'fR'].map((k) => { const m = blob(tC); m.userData.k = k; return m; });
    cam.position.set(3, 0.6, 3); cam.lookAt(0, 0.3, 0);
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = ((lt % LOOP) + LOOP) % LOOP;
    if (Q.get('px')) POLE_X = parseFloat(Q.get('px'));
    const p = Q.get('p') != null ? parseFloat(Q.get('p')) : depth(t);
    const th = lerp(TOP, BOT, p);
    placePose(th, p);
    const arms = armsFor(p);
    rig.group.updateMatrixWorld(true);
    const gy = rig.group.position.y;
    // shadows
    const sh = toGroup(wp('chest')), hp = toGroup(wp('hips')), hd = toGroup(wp('head'));
    const lowBody = Math.min(sh.y, hp.y);
    BODYSH.position.set(0, gy + 0.0015, (hd.z + TOE_Z) / 2 + 0.02);
    BODYSH.scale.set(0.62, Math.abs(hd.z - TOE_Z) + 0.3, 1);
    BODYSH.material.opacity = clamp(1.1 - lowBody * 1.3, 0.5, 0.95);
    for (const b of BLOBS) {
      const k = b.userData.k;
      if (k === 'L' || k === 'R') {
        const w = HAND[k];
        b.position.set(w.x + (k === 'L' ? 1 : -1) * 0.012, gy + 0.0025, w.z + 0.06); b.scale.set(0.2, 0.3, 1);
      } else {
        const a = toGroup(wp('ankle' + k[1]));
        b.position.set(a.x, gy + 0.0025, TOE_Z + 0.01); b.scale.set(0.13, 0.13, 1);
      }
    }
    if (Q.get('rep')) {
      const el = (S) => { const s = wp('shoulder' + S), e = arms[S].E, w = wp('wrist' + S); return (180 - s.clone().sub(e).angleTo(w.clone().sub(e)) / D2R).toFixed(0); };
      const lo = shoeLow();
      const pose = placePose(th, p); const m = rig.measure(pose); rig.setPose(pose); armsFor(p); rig.group.updateMatrixWorld(true);
      const sZ = toGroup(wp('shoulderL')).z, wZ = HAND.L.z;
      console.warn('[rep]', t.toFixed(2), 'p', p.toFixed(2), 'trunk', (th / D2R).toFixed(1), 'elbow', el('L'), el('R'),
        'shoe', lo.y.toFixed(4), lo.z.toFixed(3), 'kneeCloth', clothLow(['kneeL', 'kneeR']).toFixed(3), 'hipCloth', clothLow(['hips', 'hipL', 'hipR']).toFixed(3),
        'chestSkin', Math.min(m.y.chest, m.y.neck, m.y.head).toFixed(3), 'lineSH', (Math.atan2(toGroup(wp('shoulderL')).y - toGroup(wp('hipL')).y, toGroup(wp('shoulderL')).z - toGroup(wp('hipL')).z) / D2R).toFixed(1), 'lineAS', (Math.atan2(toGroup(wp('shoulderL')).y - toGroup(wp('ankleL')).y, toGroup(wp('shoulderL')).z - toGroup(wp('ankleL')).z) / D2R).toFixed(1), 'shoulder-wrist dz', (sZ - wZ).toFixed(3), 'elbowY', toGroup(arms.L.E).y.toFixed(3));
    }
    const yaw = qn('yaw', 62 * D2R), dist = qn('d', 7.2);
    const ty = qn('ty', 0.3), cy = qn('cy', 1.55), tz = qn('tz', -0.2);
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (Q.get('side')) { cam.position.set(6.5, 0.3, -0.12); cam.lookAt(0, 0.3, -0.12); }
    r.render(scene, cam);
  },
};
