// App exercise loop: STANDING CALF RAISE, bodyweight, fingertips on a wall (app id "calfraise").
// Seamless loop = 2 reps of REP = 2.75 s (5.5 s). Per rep (MGH Orthopaedics side view, CHCO feet close-up,
// app/ex-ref/calfraise): 0.8 s rise onto the balls of the feet, 0.4 s hold at the top, 1.2 s slow lower, 0.35 s heels-down
// pause. (Reference tempo 3.5 s/rep, compressed so 2 reps fit the 4-6 s app loop.)
// Motion model: the only driver is the foot pitch e (heel-up angle of the rear foot). Each foot pivots about a FIXED
// ball-of-foot point M on the mat; the shoe geometry is bent at the MTP line every frame by the same angle so the toe box
// stays flat on the mat (toes extend, nothing sinks). Ankle = M - R(e) * (M - ankle_rest); pelvis goes straight up (and
// follows the ankles forward by half their shift), legs solved by 2-bone IK (knee soft 2 deg -> ~0 at the top), trunk
// upright, neck neutral. Fingertips stay pinned on the wall (2-DOF solve of shoulder + elbow flexion every frame).
// Camera: 3/4 rear-side (~35 deg behind Rig's right profile), knee-to-hip height looking slightly down, wall in front.
//   node render.mjs --scene ex-calfraise --stills 0,0.8,1.0,1.8 --out out/ex-calfraise/s1
//   node render.mjs --scene ex-calfraise --from 0 --to 5.5 --out out/ex-calfraise/loop.mp4
// Debug: &t=<s> fixed loop time · &yaw= &cy= &d= &ty= &tz= camera overrides · &rep=1 logs contacts · &noshoe=1 rigid shoes
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat, createWall, createFloor } from '../rig/props.js';

const REP = 2.75, LOOP = 2 * REP;
const D2R = Math.PI / 180;
const E_MAX = 34 * D2R;     // rear-foot pitch at the top (heel ~10 cm up, MTP extension = same angle)
const TOE = 4 * D2R;        // feet almost straight (heels go straight up)
const WIDEN = 0.0;          // stance: hip-width (rest ankles)
const MTP_Z = 0.128;        // ball-of-foot line, ankle-local z (shoe sole runs -0.06 .. +0.21)
const BEND_W = 0.04;        // half-width of the shoe crease zone
const LIFT = 0.0015;        // soles rest ON the mat
let THREE, r, scene, cam, rig, kit, Q;
let REST, WALLZ = 0.42, HANDT = {}, TIPL = {};
let SHADOWS = [], SHOES = [];

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const prog = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;

// rise 0 (heels down) .. 1 (top) over one rep
function rise(t) {
  if (t < 0.8) return sine(t / 0.8);
  if (t < 1.2) return 1;
  if (t < 2.4) return 1 - sine(prog(t, 1.2, 2.4));
  return 0;
}

const qW = (b) => b.getWorldQuaternion(new THREE.Quaternion());
const pW = (b) => b.getWorldPosition(new THREE.Vector3());
function frameQ(a0, h0, a1, h1) {
  const m = (a, h) => { const x = a.clone().normalize(), y = h.clone().sub(x.clone().multiplyScalar(h.dot(x))).normalize(), z = x.clone().cross(y); return new THREE.Matrix4().makeBasis(x, y, z); };
  const M0 = m(a0, h0), M1 = m(a1, h1);
  return new THREE.Quaternion().setFromRotationMatrix(M1.multiply(M0.transpose()));
}
const toEuler = (q) => { const e = new THREE.Euler().setFromQuaternion(q, 'XYZ'); return [e.x, e.y, e.z]; };

const WR = parseFloat(new URLSearchParams(location.search).get('wr') || '-1.6');
const WY = parseFloat(new URLSearchParams(location.search).get('wy') || '1.3'), WZ = parseFloat(new URLSearchParams(location.search).get('wz') || '0');
const UPPER = (sh, el) => ({
  hips: [0, 0, 0], spine: [0.01, 0, 0], chest: [-0.01, 0, 0], neck: [0.03, 0, 0], head: [0.0, 0, 0],
  shoulderL: [sh[0], 0, sh[1]], shoulderR: [sh[0], 0, -sh[1]], elbowL: [el, 0, 0], elbowR: [el, 0, 0],
  wristL: [WR, 0, 0.0], wristR: [WR, 0, 0.0], handL: [0.12, 0.08, 0.12], handR: [0.12, 0.08, 0.12],
});

function initRest() {
  const B = rig.bones;
  rig.setPose({}); rig.group.updateMatrixWorld(true);
  const R = { bind: {}, side: {}, gy: rig.group.position.y };
  for (const j of ['hipL', 'kneeL', 'ankleL', 'hipR', 'kneeR', 'ankleR']) R.bind[j] = B[j].quaternion.clone();
  for (const S of ['L', 'R']) {
    const H = pW(B['hip' + S]), K = pW(B['knee' + S]), A = pW(B['ankle' + S]);
    const qH = qW(B['hip' + S]), qK = qW(B['knee' + S]), qA = qW(B['ankle' + S]);
    const hingeW = new THREE.Vector3(1, 0, 0).applyQuaternion(qK);
    const s = Math.sign(A.x) || (S === 'L' ? 1 : -1);
    const A1 = new THREE.Vector3(A.x + s * WIDEN, A.y, A.z);
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s * TOE);
    // ball-of-foot pivot, relative to the ankle in the (yawed) foot frame; sole bottom = rest ankle height above the mat
    const mRel = new THREE.Vector3(0, -(A.y - R.gy) + LIFT, MTP_Z);
    R.side[S] = {
      L1: H.distanceTo(K), L2: K.distanceTo(A),
      a1: K.clone().sub(H).applyQuaternion(qH.clone().invert()), h1: hingeW.clone().applyQuaternion(qH.clone().invert()),
      a2: A.clone().sub(K).applyQuaternion(qK.clone().invert()), h2: new THREE.Vector3(1, 0, 0),
      A: A1, qA, yaw, mRel, M: A1.clone().add(mRel.clone().applyQuaternion(yaw)),
      toe: new THREE.Vector3(Math.sin(s * TOE), 0, Math.cos(s * TOE)), s,
    };
  }
  return R;
}

// foot pitch e -> ankle position + foot world quaternion (pivot M fixed)
function footAt(P, e) {
  const q = P.yaw.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), e));
  const A = P.M.clone().sub(P.mRel.clone().applyQuaternion(q));
  return { A, q: q.multiply(P.qA) };
}

function legsAndRoot(pose, e, k) {
  const B = rig.bones, L = REST.side.L, R = REST.side.R;
  rig.setPose(pose); rig.group.updateMatrixWorld(true);
  const fL = footAt(L, e), fR = footAt(R, e);
  const kneeAng = mix(2.5, 0.5, k) * D2R;
  const dk = Math.sqrt(L.L1 * L.L1 + L.L2 * L.L2 + 2 * L.L1 * L.L2 * Math.cos(kneeAng));
  const H0L = pW(B.hipL), H0R = pW(B.hipR);
  const rz = 0.5 * ((fL.A.z - L.A.z) + (fR.A.z - R.A.z)) / 2 + 0.006 * k; // pelvis follows the ankles half-way (COM over the forefoot)
  const ys = ['L', 'R'].map((S) => {
    const H0 = S === 'L' ? H0L : H0R, A = S === 'L' ? fL.A : fR.A;
    const dx = H0.x - A.x, dz = H0.z + rz - A.z;
    return A.y + Math.sqrt(Math.max(0.01, dk * dk - dx * dx - dz * dz)) - H0.y;
  });
  const root = { x: 0, y: (ys[0] + ys[1]) / 2, z: rz };
  pose.root = root;
  const qPel = qW(B.hipL.parent);
  for (const S of ['L', 'R']) {
    const P = REST.side[S], f = S === 'L' ? fL : fR;
    const H = pW(B['hip' + S]).add(new THREE.Vector3(root.x, root.y, root.z));
    const w = f.A.clone().sub(H); let dd = w.length(); const wn = w.clone().normalize();
    dd = clamp(dd, Math.abs(P.L1 - P.L2) + 0.01, (P.L1 + P.L2) * 0.99998);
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
    pose['ankle' + S] = toEuler(loc(qK, f.q, REST.bind['ankle' + S]));
  }
  return pose;
}

// fingertip (world) of side S for the current bone state
function tip(S) { return rig.bones['wrist' + S].localToWorld(TIPL[S].clone()); }

// pin both fingertips on the wall: Newton on (shoulder flex, elbow flex) of the left arm, mirrored to the right
function solveArms(pose, guess) {
  let x = guess.slice();
  const f = (v) => {
    const p = { ...pose, ...armSet(v) };
    rig.setPose(p); rig.group.updateMatrixWorld(true);
    const tp = tip('L');
    return [tp.y - HANDT.y, tp.z - HANDT.z];
  };
  for (let it = 0; it < 8; it++) {
    const f0 = f(x); if (Math.abs(f0[0]) + Math.abs(f0[1]) < 2e-4) break;
    const h = 1e-3, fa = f([x[0] + h, x[1]]), fb = f([x[0], x[1] + h]);
    const j00 = (fa[0] - f0[0]) / h, j10 = (fa[1] - f0[1]) / h, j01 = (fb[0] - f0[0]) / h, j11 = (fb[1] - f0[1]) / h;
    const det = j00 * j11 - j01 * j10; if (Math.abs(det) < 1e-9) break;
    x = [x[0] - (j11 * f0[0] - j01 * f0[1]) / det, x[1] - (-j10 * f0[0] + j00 * f0[1]) / det];
  }
  Object.assign(pose, armSet(x));
  return x;
}
// arm joints for (shoulder flex, elbow flex); the wrist counter-rotates so the palm keeps one world orientation (flat on
// the wall) -> with the palm point pinned, the hand neither slides nor rocks into the wall
function armSet(v) {
  const wr = WR - (v[0] - ARM_REF[0]) - (v[1] - ARM_REF[1]);
  return { shoulderL: [v[0], 0, ABD], shoulderR: [v[0], 0, -ABD], elbowL: [v[1], 0, 0], elbowR: [v[1], 0, 0], wristL: [wr, WY, WZ], wristR: [wr, -WY, -WZ] };
}
const ABD = parseFloat(new URLSearchParams(location.search).get("abd") || "0.15");
let ARM0 = null; const ARM_REF = [parseFloat(new URLSearchParams(location.search).get('a0') || '-0.3'), parseFloat(new URLSearchParams(location.search).get('a1') || '-0.6')]; ARM0 = ARM_REF.slice();

function poseAt(t) {
  const k = rise(t), e = E_MAX * k;
  const pose = UPPER([ARM0[0], ABD], ARM0[1]);
  legsAndRoot(pose, e, k);
  solveArms(pose, ARM0);
  return { pose, k, e };
}

// ---- shoe crease: bend the toe box up about the MTP line by the foot pitch, so it stays flat on the mat
function initShoes() {
  for (const S of ['L', 'R']) {
    const bone = rig.bones['ankle' + S];
    const meshes = bone.children.filter((c) => c.isMesh && c.material === rig.materials.shoe);
    for (const m of meshes) {
      const g = m.geometry;
      if (SHOES.some((s) => s.g === g)) continue;
      SHOES.push({ g, S, p0: g.attributes.position.array.slice(), n0: g.attributes.normal ? g.attributes.normal.array.slice() : null, py: REST.side[S].mRel.y - LIFT });
    }
  }
  if (Q.get('rep')) console.warn('[calf] shoes', SHOES.length, SHOES.map((s) => s.p0.length / 3).join(','));
}
function bendShoes(e) {
  for (const s of SHOES) {
    const p = s.g.attributes.position.array, n = s.g.attributes.normal ? s.g.attributes.normal.array : null, p0 = s.p0, n0 = s.n0;
    for (let i = 0; i < p0.length; i += 3) {
      const y = p0[i + 1], z = p0[i + 2];
      const u = clamp((z - (MTP_Z - BEND_W)) / (2 * BEND_W)), w = u * u * (3 - 2 * u);
      const a = -e * w, c = Math.cos(a), sn = Math.sin(a);
      const dy = y - s.py, dz = z - MTP_Z;
      p[i] = p0[i]; p[i + 1] = s.py + dy * c - dz * sn; p[i + 2] = MTP_Z + dy * sn + dz * c;
      if (n) { const ny = n0[i + 1], nz = n0[i + 2]; n[i] = n0[i]; n[i + 1] = ny * c - nz * sn; n[i + 2] = ny * sn + nz * c; }
    }
    s.g.attributes.position.needsUpdate = true; if (n) s.g.attributes.normal.needsUpdate = true;
    s.g.computeBoundingSphere();
  }
}

function glowPool() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(40,110,235,0.30)'); gr.addColorStop(0.5, 'rgba(40,110,235,0.10)'); gr.addColorStop(1, 'rgba(40,110,235,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function blobTex() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(2,6,20,0.95)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.6)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 47%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    const o = { uniforms: rig.uniforms };
    const mat = createMat(THREE, { ...o, w: 1.2, l: 0.92, color: '#2B3A63' }); mat.position.z = -0.1; scene.add(mat);
    rig.group.position.y = mat.userData.top;
    // camera on -x / -z (behind Rig's right side): key light from the camera side, lime rim from the front-left
    kit.key.position.set(-3.0, 3.1, -1.6); kit.rim.position.set(2.8, 1.5, 2.4);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    REST = initRest();
    // fingertip point in the wrist frame (rest pose): ~16 cm along the forearm direction from the wrist
    rig.setPose({}); rig.group.updateMatrixWorld(true);
    for (const S of ['L', 'R']) {
      const Wp = pW(rig.bones['wrist' + S]), E = pW(rig.bones['elbow' + S]);
      const tw = Wp.clone().add(Wp.clone().sub(E).normalize().multiplyScalar(parseFloat(Q.get('hl') || '0.08')));
      TIPL[S] = rig.bones['wrist' + S].worldToLocal(tw);
    }
    // wall position: where the fingertips land in the heels-down pose with the reference arm angles
    {
      const pose = UPPER([ARM0[0], ABD], ARM0[1]); legsAndRoot(pose, 0, 0);
      rig.setPose({ ...pose, ...armSet(ARM_REF) });
      rig.group.updateMatrixWorld(true);
      const tp = tip('L'); HANDT = { y: tp.y, z: tp.z };
      // wall = front-most point of the real hand meshes (palm / fingers), + 2 mm so the skin rests ON the wall
      const bx = new THREE.Box3(); rig.bones.wristL.traverse((c) => { if (c.isMesh && c.geometry) bx.expandByObject(c, true); });
      WALLZ = bx.max.z + 0.002;
      if (Q.get('rep')) console.warn('[calf] wall', WALLZ.toFixed(3), 'hand y', tp.y.toFixed(3));
    }
    const wall = createWall(THREE, { ...o, w: 20, h: 3.6, color: '#132A5C', base: '#0E1F47' });
    wall.rotation.y = Math.PI; wall.position.z = WALLZ; if (!Q.get('nowall')) scene.add(wall);
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.6), new THREE.MeshBasicMaterial({ map: glowPool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    gl.rotation.y = Math.PI; gl.position.set(0.0, 1.05, WALLZ - 0.004); gl.renderOrder = -2; scene.add(gl);
    const floor = createFloor(THREE, { ...o, w: 20, d: 6, color: '#0C1A3D' }); floor.position.z = WALLZ - 3; scene.add(floor);
    // contact shadows: forefoot (always on), heel (fades + spreads as the heel lifts), fingertips on the wall
    const tex = blobTex();
    const mk = (S, kind) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })); m.renderOrder = 1; m.userData = { S, kind }; scene.add(m); return m; };
    for (const S of ['L', 'R']) { const a = mk(S, 'fore'), b = mk(S, 'heel'), c = mk(S, 'hand'); a.rotation.x = b.rotation.x = -Math.PI / 2; c.rotation.y = Math.PI; SHADOWS.push(a, b, c); }
    if (!Q.get('noshoe')) initShoes();
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const tr = ((t % REP) + REP) % REP;
    const { pose, k, e } = poseAt(tr);
    ARM0 = [pose.shoulderL[0], pose.elbowL[0]];
    rig.setPose(pose);
    if (SHOES.length) bendShoes(e);
    kit.update();
    rig.group.updateMatrixWorld(true);
    const my = rig.group.position.y;
    for (const sh of SHADOWS) {
      const { S, kind } = sh.userData, P = REST.side[S];
      if (kind === 'fore') { sh.position.set(P.M.x, my + 0.002, P.M.z + 0.03); sh.rotation.z = -P.s * TOE; sh.scale.set(0.15, mix(0.24, 0.17, k), 1); sh.material.opacity = mix(0.75, 0.95, k); }
      else if (kind === 'heel') { sh.position.set(P.A.x, my + 0.0021, P.A.z - 0.02 + 0.03 * k); sh.rotation.z = -P.s * TOE; sh.scale.set(mix(0.15, 0.2, k), mix(0.22, 0.26, k), 1); sh.material.opacity = mix(0.8, 0.22, k); }
      else { const tp = tip(S); sh.position.set(tp.x, tp.y + 0.01, WALLZ - 0.003); sh.scale.set(0.13, 0.2, 1); sh.material.opacity = 0.55; }
    }
    if (Q.get('rep')) {
      const tl = tip('L'), A = pW(rig.bones.ankleL);
      console.warn('[rep] t', t.toFixed(2), 'k', k.toFixed(2), 'root', JSON.stringify(pose.root), 'tip', tl.y.toFixed(3), tl.z.toFixed(3), 'wall', WALLZ.toFixed(3), 'ankle', A.y.toFixed(3), A.z.toFixed(3), 'arm', ARM0.map((x) => x.toFixed(3)).join(','));
    }
    const yaw = parseFloat(Q.get('yaw') || '-2.0'), dist = parseFloat(Q.get('d') || '7.3');   // ~15% headroom at the top of the 4:5 crop (session player progress bar)
    const ty = parseFloat(Q.get('ty') || '0.92'), cy = parseFloat(Q.get('cy') || '0.8'), tz = parseFloat(Q.get('tz') || '0.05');
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
