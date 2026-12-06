// App exercise loop: WALL SIT, isometric hold (app id "wallsit"). 6.0 s seamless loop = two slow breaths (1.5 s in /
// 1.5 s out, x2); frame(6) == frame(0). Reference: app/ex-ref/wallsit/REF.md (E3 Rehab = hold pose, MedBridge = angles +
// 3/4 camera, Chelmsford Physio / Show Up Fitness = shins vertical, feet ~2 ft out).
// Pose: thighs ~parallel (hip a touch above the knee), knee over ankle (shin ~vertical), whole foot flat, hip-width,
// toes slightly out, trunk upright with glutes + back + shoulder blades on the wall, head just off it, hands resting on
// the front of the thighs near the knees. Only the breath moves: chest / shoulders rise ~1 cm, the arms follow a touch.
// Contacts: root solved ONCE in init (groundPose: soles on the mat, back-most trunk point on the wall) and never moved
// afterwards -> feet / glutes cannot slide. CLOTH_WALL / CLOTH_MAT: measure() samples the skin + pants mesh, but the
// shaded joggers / shirt read ~1-2 cm thicker, so the trunk is pushed that far off the wall (verified with low side stills).
// Camera: 3/4 side (~21 deg off profile so the back on the wall and the vertical shin both read, Rig's right side, the open side of the wall), above hip height looking
// down a little so the mat reads as floor and the wall as a vertical plane. App crop = centre 1080x1350 (y 285..1635).
//   node render.mjs --scene ex-wallsit --stills 0,1.5,3 --out out/ex-wallsit/s1
//   node render.mjs --scene ex-wallsit --from 0 --to 6 --out out/ex-wallsit/loop.mp4
// Debug: &t=<s> freeze time · &yaw= &cy= &d= &ty= &tz= camera · &rep=1 logs contacts · pose knobs: &th= &kn= &sf= &el= &sz=
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createWall, createFloor, createMat } from '../rig/props.js';

const LOOP = 6, BR = 3; // one breath = 3 s
const D = Math.PI / 180;
let THREE, r, scene, cam, rig, kit, Q, WALL, BASE, MATTOP = 0;
let BLOBS = [], SHADOWS = [];
let QARM = null, UA = 0.29, FA = 0.255, HAND = null;
const mir = (v) => [v[0], -v[1], -v[2]];
const lerp = (a, b, k) => a + (b - a) * k;
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);

// breath 0 (exhale end) .. 1 (inhale peak): 0 at t = 0, 3, 6; 1 at 1.5, 4.5
const breath = (t) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (((t % BR) + BR) % BR) / BR);

// lower body + trunk (radians). th = thigh angle below horizontal-forward (deg from vertical = 90 - th)
function legs(sp, hd) {
  const HT = qn('ht', -0.05);                     // pelvis: slight posterior tilt -> lower back near-flat on the wall
  const thigh = qn('th', 89) * D;                 // thigh from vertical (forward): 89 = thighs ~parallel, hips just above the knees
  const shin = qn('sh', 2) * D;                   // shin from vertical (forward): knee just over the ankle
  const AB = qn('ab', 0.12), TO = qn('to', 0.24); // knees a little apart (over the 2nd toe), toes ~9 deg out
  const hip = -thigh - HT, knee = thigh - shin;
  return {
    root: { rx: 0 },
    hips: [HT, 0, 0], spine: [sp, 0, 0], chest: [0.0, 0, 0], neck: [0.03, 0, 0], head: [hd, 0, 0], belly: 0.95,
    hipL: [hip, 0, AB], hipR: [hip, 0, -AB], kneeL: [knee, 0, 0], kneeR: [knee, 0, 0],
    ankleL: [shin, TO, -AB * 0.6], ankleR: [shin, -TO, AB * 0.6],
  };
}

// arms: hands resting on the front of the thighs near the knees (shoulder flexion sf, elbow flexion el, adduction sz)
function arms(b) {
  const sf = (qn('sf', 30) + 2 * b) * D, el = (qn('el', 28) - 1 * b) * D, sz = qn('sz', 0.2) - 0.02 * b;
  const s = [-sf, qn('sy', -0.2), sz];
  return {
    shoulderL: s, shoulderR: mir(s), elbowL: [-el, 0, 0], elbowR: [-el, 0, 0],
    wristL: [qn('wx', 0.35), 0, qn('wz', 0.0)], wristR: mir([qn('wx', 0.35), 0, qn('wz', 0.0)]),
    handL: [0.22, 0.18, 0.12], handR: [0.24, 0.2, 0.14],
  };
}

const bis = (f, lo, hi, it = 16) => { const flo = f(lo); for (let i = 0; i < it; i++) { const mid = (lo + hi) / 2; if ((f(mid) > 0) === (flo > 0)) lo = mid; else hi = mid; } return (lo + hi) / 2; };

// solve the spine pitch so the shoulder blades are as far back as the glutes (flat back on the wall), then the head
// pitch so the back of the head sits HEAD_GAP in front of the shoulder blades; ground on the mat + wall once.
function buildBase() {
  const A0 = arms(0);
  const back = (m) => Math.min(m.z.chest, m.z.spine), glute = (m) => Math.min(m.z.hips, m.z.hipL, m.z.hipR);
  const sp = Q.get('sp') != null ? qn('sp', 0) : bis((s) => { const m = rig.measure({ ...legs(s, 0), ...A0 }); return back(m) - glute(m) - qn('lb', 0.0); }, -0.4, 0.4);
  const HG = qn('hg', 0.012);
  const hd = Q.get('hd') != null ? qn('hd', 0) : bis((h) => { const m = rig.measure({ ...legs(sp, h), ...A0 }); return m.z.head - back(m) - HG; }, -0.5, 0.4);
  const g = rig.groundPose({ ...legs(sp, hd), ...A0 }, { wall: WALL + qn('cw', 0.004) });
  g.root.y += qn('cm', 0.0);
  const out = { ...legs(sp, hd), root: g.root };
  if (Q.get('rep')) console.warn('[base] spine', sp.toFixed(3), 'head', hd.toFixed(3), JSON.stringify(g.root));
  return out;
}

function poseAt(t) {
  const b = breath(t);
  const p = { ...BASE, ...arms(b) };
  // inhale: ribcage lifts (chest pitched back a hair -> sternum up), shoulders rise; neck / head counter so the gaze stays
  p.chest = [-0.022 * b, 0, 0]; p.neck = [0.03 + 0.012 * b, 0, 0]; p.head = [BASE.head[0] + 0.01 * b, 0, 0];
  // (no belly breathing: the belly scale also counter-scales the legs and lifts / sinks the feet)
  return p;
}

// ---- hands: 2-bone IK onto fixed points on top of the thighs (so the palms never slide while the chest breathes)
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (j) => rig.bones[j].getWorldPosition(V());
const quatFromAxes = (x, y, z) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw)); bone.updateMatrixWorld(true);
}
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
  const xU = V().crossVectors(yU, zU).normalize();
  setWorldQuat(sh, quatFromAxes(xU, yU, zU).multiply(QARM[S].clone().invert()));
  const Tw = Sp.clone().add(u.clone().multiplyScalar(d));
  const yF = E.clone().sub(Tw).normalize();
  const zF = V().crossVectors(xU, yF).normalize();
  setWorldQuat(el, quatFromAxes(xU, yF, zF));
  // hand: palm down on the thigh, fingers forward over the knee, slightly in and draped down
  const fwd = V(-sx * qn('fi', 0.18), -qn('fd', 0.25), 1).normalize();
  const up = V(0, 1, 0); const xH0 = up.clone().sub(fwd.clone().multiplyScalar(up.dot(fwd))).normalize().multiplyScalar(sx);
  const yH = fwd.clone().negate(), zH = V().crossVectors(xH0, yH).normalize();
  setWorldQuat(wr, quatFromAxes(xH0, yH, zH));
  return E;
}
// wrist targets: on the top of each thigh, HK of the way from hip to knee, HY above the bone line (pants + hand)
function handTargets() {
  rig.setPose({ ...BASE, ...arms(0) }); rig.group.updateMatrixWorld(true);
  const out = {};
  for (const S of ['L', 'R']) {
    const H = wp('hip' + S), K = wp('knee' + S), sx = S === 'L' ? 1 : -1;
    out[S] = H.lerp(K, qn('hk', 0.72)).add(V(-sx * qn('hx', 0.0), qn('hy', 0.105), 0));
  }
  return out;
}

function blobTex(a0 = 0.85) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64); rg.addColorStop(0, `rgba(2,6,20,${a0})`); rg.addColorStop(0.5, `rgba(2,6,20,${a0 * 0.5})`); rg.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(cv);
}
function glowPool() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(40,110,235,0.18)'); gr.addColorStop(0.5, 'rgba(40,110,235,0.07)'); gr.addColorStop(1, 'rgba(40,110,235,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; return tex;
}
function glowTexture(W, H) {
  const cv = document.createElement('canvas'); cv.width = W / 4; cv.height = H / 4;
  const g = cv.getContext('2d'), w = cv.width, h = cv.height;
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, w, h);
  const gr = g.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, w * 0.8);
  gr.addColorStop(0, 'rgba(31,99,214,0.40)'); gr.addColorStop(0.45, 'rgba(31,99,214,0.15)'); gr.addColorStop(1, 'rgba(31,99,214,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; return tex;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = glowTexture(ctx.W, ctx.H);
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 60);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    WALL = rig.WALL_Z;
    const o = { uniforms: rig.uniforms };
    // wall: same lit navy as calfraise / chintuck. Its own key (view space, toward the camera) so the toon shader keeps it in
    // the base tone instead of the deep shade it got from Rig's key at this 3/4 angle (read as a black slab in the app)
    const wall = createWall(THREE, { uniforms: { uKey: { value: new THREE.Vector3(0.25, 0.45, 1).normalize() }, uRimDir: rig.uniforms.uRimDir, uRes: rig.uniforms.uRes }, w: 14, h: 3.6, color: '#132A5C', base: '#0E1F47' });
    wall.position.z = WALL; scene.add(wall);
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 5.5), new THREE.MeshBasicMaterial({ map: glowPool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    gl.position.set(0, 0.95, WALL + 0.004); gl.renderOrder = -2; scene.add(gl);
    const floor = createFloor(THREE, { ...o, w: 14, d: 6, color: '#0C1A3D' });
    floor.position.z = WALL + 3; scene.add(floor);
    // studio mat, back edge against the wall (same colour as the other moves)
    const ML = 1.0, mat = createMat(THREE, { ...o, w: 1.25, l: ML, color: '#2B3A63' });
    mat.position.z = WALL + 0.012 + ML / 2; scene.add(mat);
    MATTOP = mat.userData.top; rig.group.position.y = MATTOP;
    // soft contact shadows: on the wall behind glutes / back / shoulder blades / head, on the mat under each shoe
    {
      const tx = blobTex(0.85);
      const mk = (j, sx, sy, dx = 0, dy = 0, op = 1) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthWrite: false, opacity: op })); m.scale.set(sx, sy, 1); m.renderOrder = 2; scene.add(m); BLOBS.push({ m, j, dx, dy }); };
      mk('chest', 0.95, 0.9, 0, 0.02, 0.75); mk('spine', 0.8, 0.7, 0, 0, 0.55); mk('hips', 0.85, 0.55, 0, -0.08, 0.7); mk('head', 0.42, 0.5, 0, 0.04, 0.45);
      const ts = blobTex(0.95);
      SHADOWS = ['L', 'R'].map((S) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: ts, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
        m.rotation.x = -Math.PI / 2; m.renderOrder = 1; m.userData.S = S; scene.add(m); return m;
      });
    }
    // camera on -x (Rig's right): key from the camera side, lime rim from behind / above
    kit.key.position.set(-3.0, 3.1, 2.8); kit.rim.position.set(3.0, 1.6, -1.0);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    BASE = buildBase();
    { const ab = 35 * D; QARM = { L: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -ab) }; }
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    HAND = handTargets();
    cam.position.set(-4, 1.3, 4); cam.lookAt(0, 0.7, 0.2);
    kit.prewarm(r, cam);
  },
  frame(lt) {
    let t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    t = ((t % LOOP) + LOOP) % LOOP;
    const p = poseAt(t);
    if (Q.get('rep')) {
      const m = rig.measure(p); const z = (j) => (m.z[j] - WALL).toFixed(3);
      console.warn(`[rep] t=${t.toFixed(2)} wall gap: hips ${z('hips')} hipL ${z('hipL')} spine ${z('spine')} chest ${z('chest')} head ${z('head')} | soles ${m.y.ankleL.toFixed(4)} minY ${m.minY.toFixed(4)} kneeZmax ${m.zMax.kneeL.toFixed(3)} ankZmax ${m.zMax.ankleL.toFixed(3)}`);
    }
    rig.setPose(p);
    rig.group.updateMatrixWorld(true);
    for (const [S, sx] of [['L', 1], ['R', -1]]) solveArm(S, HAND[S], V(sx * qn('px', 0.7), -0.2, -1).normalize(), sx);
    kit.update();
    for (const b of BLOBS) { const w = wp(b.j); b.m.position.set(w.x + b.dx, w.y + b.dy, WALL + 0.004); }
    for (const sh of SHADOWS) {
      const S = sh.userData.S, A = wp('ankle' + S), s = S === 'L' ? 1 : -1, to = qn('to', 0.24);
      sh.position.set(A.x + Math.sin(s * to) * 0.06, MATTOP + 0.002, A.z + Math.cos(s * to) * 0.06);
      sh.rotation.z = -s * to; sh.scale.set(0.2, 0.4, 1);
    }
    const yaw = qn('yaw', -69 * D), dist = qn('d', 6.0), ty = qn('ty', 0.62), cy = qn('cy', 1.25), tz = qn('tz', 0.12);
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
