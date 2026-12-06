// App exercise loop: wall slide / wall angel, W -> Y ("wallhand"). 5 s, 1 rep, seamless (t=5 == t=0).
// Reference: Potomac Physical Medicine (Dr. Matt Fontaine, PT) front-view demo = timing source, Vive Health (David Lee,
// DPT) for the W / Y shapes, Dr. Carl Baird (3/4 view) for feet away from the wall, soft knees, back flat on the wall.
// Tempo: 0-0.15 bottom W (squeeze) · 0.15-1.95 slide up (1.8 s) · 1.95-2.55 top Y hold · 2.55-4.55 slide down (2.0 s,
// elbows drawn to the ribs) · 4.55-5.0 bottom pause. Sine-type ease on each slide.
// Body: glutes, upper back and back of the head on the wall (solved in init), feet ~25 cm out, knees soft, ribs down.
// Arms: built in the chest frame (abduction in the frontal plane + elbow flex), then tilted back about the forearm axis
// by the angle that puts the elbow / back of the hand exactly on the wall (bisection every frame) -> no wall clipping,
// no floating wrists. Root never moves -> feet / glutes stay planted.
// Camera: 3/4 front (~36 deg), chest height, fixed. Frame 1080x1920; app crop = centre 1080x1350 (y 285..1635).
// Debug: &kf=<0..5> freeze time · &yaw= &d= &ty= &cy= camera · &rep=1 logs contacts (console.warn)
import { renderer3 } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createWall, createFloor } from '../rig/props.js';

const LOOP = 5;
const D = Math.PI / 180;
let THREE, r, scene, cam, rig, kit, Q, BASE, WALL, BLOBS = [];
const mir = (v) => [v[0], -v[1], -v[2]];
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, k)));
const lerp = (a, b, k) => a + (b - a) * k;

// rep progress u: 0 = bottom W, 1 = top Y; dn = 1 while sliding down (elbows pulled to the ribs)
function phase(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  if (t < 0.15) return { u: 0, dn: 0, sq: 1 - t / 0.15 * 0.0 };
  if (t < 1.95) return { u: sine((t - 0.15) / 1.8), dn: 0, sq: 1 - sine((t - 0.15) / 0.6) };
  if (t < 2.55) return { u: 1, dn: 0, sq: 0 };
  if (t < 4.55) { const k = (t - 2.55) / 2.0; return { u: 1 - sine(k), dn: Math.sin(Math.PI * k), sq: sine((k - 0.6) / 0.4) }; }
  return { u: 0, dn: 0, sq: 1 };
}

// left-arm targets for progress u (right arm mirrored)
// abd = upper-arm angle from hanging down, in the frontal plane (deg); flex = elbow flexion (deg)
function armTargets(u, dn, sq) {
  const abd = lerp(78, 148, u) - 5 * dn - 3 * sq; // on the way down / at the bottom: elbows drawn toward the ribs
  const flex = lerp(94, 10, u) + 4 * sq;
  return { abd, flex };
}

let qa, qb, qc, qd, qT, eu, vF, vU, CQI = null;
function shoulderEuler(abd, flex, phi, psi = 0) {
  // Qe = R(forearm axis, phi) * Rz(abd - 90) * Euler(-90, 0, 90 - 13)  (horizontal arm, forearm bend plane pointing up)
  qa.setFromEuler(eu.set(-Math.PI / 2, 0, Math.PI / 2 - 13 * D, 'XYZ'));
  qb.setFromAxisAngle(new THREE.Vector3(0, 0, 1), (abd - 90) * D);
  const fa = (abd + flex) * D; // forearm direction, angle from straight down (CCW seen from the front, L arm)
  vF.set(Math.sin(fa), -Math.cos(fa), 0).normalize();
  qc.setFromAxisAngle(vF, phi);
  qT.copy(qc).multiply(qb).multiply(qa);
  // psi: extra external rotation about the (tilted) upper arm -> swings the forearm / hand back to the wall, elbow fixed
  const ua = abd * D; vU.set(Math.sin(ua), -Math.cos(ua), 0).applyQuaternion(qc).normalize();
  qd.setFromAxisAngle(vU, psi); qT.premultiply(qd);
  if (CQI) qT.premultiply(CQI); // built in the group frame (wall-parallel plane) -> into the chest frame
  eu.setFromQuaternion(qT, 'XYZ');
  return [eu.x, eu.y, eu.z];
}

function armPose(abd, flex, phi, wr, psi = 0) {
  const sh = shoulderEuler(abd, flex, phi, psi);
  const el = [-(flex * D) + 0.16, 0, 0];
  return { shoulderL: sh, shoulderR: mir(sh), elbowL: el, elbowR: el, wristL: wr, wristR: mir(wr), handL: [0.12, 0.1, 0.12], handR: [0.12, 0.1, 0.12] };
}

// tilt the arm back until the elbow touches the wall (gap ~6 mm), then rotate the forearm about the upper arm until the
// back of the hand touches too (both solved by bisection; elbow gap target eg lets the elbow lift a touch at the top)
const bis = (f, lo, hi, it = 15) => { const flo = f(lo); for (let i = 0; i < it; i++) { const mid = (lo + hi) / 2; if ((f(mid) > 0) === (flo > 0)) lo = mid; else hi = mid; } return (lo + hi) / 2; };
function solveArm(base, abd, flex, wr, eg) {
  const phi = bis((ph) => rig.measure({ ...base, ...armPose(abd, flex, ph, wr, 0) }).z.elbowL - (WALL + eg), -0.3, 1.0);
  const psi = bis((ps) => rig.measure({ ...base, ...armPose(abd, flex, phi, wr, ps) }).z.wristL - (WALL + 0.006), -0.8, 0.9);
  return { phi, psi };
}

function poseAt(t) {
  const { u, dn, sq } = phase(t);
  const { abd, flex } = armTargets(u, dn, sq);
  const WY = Q.get('wy') != null ? parseFloat(Q.get('wy')) : 1.3, WZ = Q.get('wz') != null ? parseFloat(Q.get('wz')) : -0.12;
  const wr = [0, WY, WZ]; // hand twist: palm forward, back of the hand to the wall
  const { phi, psi } = solveArm(BASE, abd, flex, wr, lerp(0.006, 0.02, u * u));
  const p = { ...BASE, ...armPose(abd, flex, phi, wr, psi) };
  return { p, u, phi: psi };
}

// lower body + trunk: feet out, knees soft, pelvis neutral-to-slightly-posterior (lower back flat), chin tucked.
// The 3 trunk contacts (glutes, upper back, head) are solved here once; the root never moves afterwards.
function buildBase() {
  const lean = -0.085, hip = -0.3, knee = 0.32;
  const legs = (spine, head) => ({
    root: { rx: lean },
    hips: [-0.04, 0, 0], spine: [spine, 0, 0], chest: [0.0, 0, 0], neck: [0.02, 0, 0], head: [head, 0, 0], belly: 0.96,
    hipL: [hip, 0, 0.05], hipR: [hip, 0, -0.05], kneeL: [knee, 0, 0], kneeR: [knee, 0, 0],
    ankleL: [-(lean - 0.04 + hip + knee), 0, -0.05], ankleR: [-(lean - 0.04 + hip + knee), 0, 0.05],
  });
  const W0 = armPose(78, 94, 0.3, [0, 0, -0.12]);
  // spine pitch: upper back and glutes equally far back
  const fS = (s) => { const m = rig.measure({ ...legs(s, 0), ...W0 }); return Math.min(m.z.chest, m.z.spine) - Math.min(m.z.hips, m.z.hipL, m.z.hipR); };
  let lo = -0.3, hi = 0.3; const f0 = fS(lo);
  for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if ((fS(mid) > 0) === (f0 > 0)) lo = mid; else hi = mid; }
  const sp = (lo + hi) / 2;
  // head pitch: back of the head on the same plane (chin slightly tucked = head pitched forward a touch)
  const fH = (h) => { const m = rig.measure({ ...legs(sp, h), ...W0 }); return m.z.head - Math.min(m.z.chest, m.z.spine); };
  lo = -0.5; hi = 0.4; const h0 = fH(lo);
  for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if ((fH(mid) > 0) === (h0 > 0)) lo = mid; else hi = mid; }
  const hd = (lo + hi) / 2;
  const g = rig.groundPose({ ...legs(sp, hd), ...W0 }, { wall: WALL });
  const out = { ...legs(sp, hd), root: g.root };
  if (Q.get('rep')) console.warn('[base] spine', sp.toFixed(3), 'head', hd.toFixed(3), JSON.stringify(g.root));
  return out;
}

function frame(lt) {
  // the test scene only runs 0..1.6 s: &off= shifts the clock (the full loop is rendered in 1.6 s chunks)
  let t = Q.get('kf') != null ? parseFloat(Q.get('kf')) : lt + parseFloat(Q.get('off') || '0');
  t = ((t % LOOP) + LOOP) % LOOP;
  const { p, phi } = poseAt(t);
  if (Q.get('rep')) {
    const m = rig.measure(p);
    const z = (j) => (m.z[j] - WALL).toFixed(3);
    console.warn(`[rep] t=${t.toFixed(2)} phi=${phi.toFixed(3)} gap: hips ${z('hips')} hipL ${z('hipL')} spine ${z('spine')} chest ${z('chest')} head ${z('head')} elbow ${z('elbowL')} wrist ${z('wristL')} shoulder ${z('shoulderL')} | minY ${m.minY.toFixed(4)}`);
  }
  rig.setPose(p);
  rig.materials.skin.uniforms.uCavInk.value = parseFloat(Q.get('cav') || '0.15'); // armpit cavity ink reads as dark blobs in this arm pose
  kit.update();
  // soft contact shadows on the wall where the back, head, elbows and wrists touch it
  for (const b of BLOBS) { const w = rig.bones[b.j].getWorldPosition(new THREE.Vector3()); b.m.position.set(w.x + b.dx, w.y + b.dy, WALL + 0.004); }
  const yaw = parseFloat(Q.get('yaw') || '1.15');
  const d = parseFloat(Q.get('d') || '7.0'), ty = parseFloat(Q.get('ty') || '1.1'), cy = parseFloat(Q.get('cy') || '1.5');
  cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d);
  cam.lookAt(0, ty, 0);
  r.render(scene, cam);
}

function glowTexture(W, H) {
  const cv = document.createElement('canvas'); cv.width = W / 4; cv.height = H / 4;
  const g = cv.getContext('2d'), w = cv.width, h = cv.height;
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, w, h);
  const cx = w / 2, cy = h * 0.42, rr = w * 0.8;
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
  gr.addColorStop(0, 'rgba(31,99,214,0.40)'); gr.addColorStop(0.45, 'rgba(31,99,214,0.15)'); gr.addColorStop(1, 'rgba(31,99,214,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glowPool() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(40,110,235,0.16)'); gr.addColorStop(0.5, 'rgba(40,110,235,0.06)'); gr.addColorStop(1, 'rgba(40,110,235,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    qa = new THREE.Quaternion(); qb = new THREE.Quaternion(); qc = new THREE.Quaternion(); qd = new THREE.Quaternion(); qT = new THREE.Quaternion();
    eu = new THREE.Euler(); vF = new THREE.Vector3(); vU = new THREE.Vector3();
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = glowTexture(ctx.W, ctx.H);
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 60);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    WALL = rig.WALL_Z;
    const o = { uniforms: rig.uniforms };
    const wall = createWall(THREE, { ...o, w: 14, h: 3.6, color: Q.get('wc') ? '#' + Q.get('wc') : '#14295A', base: '#0F2049' });
    wall.position.z = WALL; scene.add(wall);
    // the app's blue radial glow, as a soft light pool on the wall behind Rig (additive, unlit)
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), new THREE.MeshBasicMaterial({ map: glowPool(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    gl.position.set(0.1, 1.2, WALL + 0.004); gl.renderOrder = -2; scene.add(gl);
    const floor = createFloor(THREE, { ...o, w: 14, d: 6, color: '#0C1A3D' });
    floor.position.z = WALL + 3; scene.add(floor);
    { // contact-shadow blobs on the wall (multiplied dark navy, soft edges)
      const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
      const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64); rg.addColorStop(0, 'rgba(3,8,24,0.85)'); rg.addColorStop(0.5, 'rgba(3,8,24,0.4)'); rg.addColorStop(1, 'rgba(3,8,24,0)');
      g.fillStyle = rg; g.fillRect(0, 0, 128, 128); const tx = new THREE.CanvasTexture(cv);
      const BS = +(Q.get('bs') || 1.7); const mk = (j, sx, sy, dx = 0, dy = 0, op = 1) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthWrite: false, opacity: op })); m.scale.set(sx * BS, sy * BS, 1); m.renderOrder = 2; scene.add(m); BLOBS.push({ m, j, dx, dy }); };
      mk('chest', 0.62, 0.62, 0, 0.02, 0.8); mk('spine', 0.5, 0.5, 0, 0, 0.6); mk('head', 0.3, 0.36, 0, 0.02, 0.7);
      mk('elbowL', 0.2, 0.2, 0, 0, 0.75); mk('elbowR', 0.2, 0.2, 0, 0, 0.75); mk('wristL', 0.2, 0.24, 0, 0.04, 0.75); mk('wristR', 0.2, 0.24, 0, 0.04, 0.75);
      mk('hips', 0.42, 0.34, 0, -0.06, 0.6);
    }
    BASE = buildBase();
    // chest orientation in the group frame (trunk lean + spine pitch): the arm targets are defined parallel to the wall
    rig.setPose(BASE); rig.group.updateMatrixWorld(true);
    CQI = rig.bones.chest.getWorldQuaternion(new THREE.Quaternion()).premultiply(rig.group.getWorldQuaternion(new THREE.Quaternion()).invert()).invert();
    cam.position.set(4, 1.2, 5.6); cam.lookAt(0, 1.06, 0);
    kit.prewarm(r, cam);
  },
  frame,
};
