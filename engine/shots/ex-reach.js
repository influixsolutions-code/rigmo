// App exercise loop: standing overhead reach hold ("reach"). 6 s, 1 rep, seamless (t=6 == t=0).
// Reference: VA MOVE! "Overhead Stretch" (front, arms sweep out to the sides, straight arms overhead, hands meet,
// one slow breath), Rehab 2 Perform (3/4 side: vertical trunk with full shoulder flexion), El Paso PT (ribs down).
// Tempo: 0-1.7 sweep up (side arc, scapular plane) · 1.7-2.9 inhale, grow tall · 2.9-4.1 exhale, ribs knit down,
// keep height · 4.1-6.0 sweep down the same arc, settle. Arms end in a narrow V (clear of the head), soft elbows on the arc.
// Camera: 3/4 front (~34 deg), chest height, slightly low, very slow 2 deg drift that returns at t=6.
// Frame 1080x1920; the app crop is the centre 1080x1350 (y 285..1635) -> composition lives in that band.
// Debug: &kf=<0..6> freezes the time · &yaw= &d= &ty= &cy= camera overrides · &p=<json> pose override (left arm, mirrored) · &arm=a,pl,tw;... (rest;side;over;tall;exh) · &el=deg x5 elbows · &pit=0|dbg
import { renderer3 } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const LOOP = 6, T1 = 1.7, T2 = 2.9, T3 = 4.1; // sweep up 0-1.7 · inhale/tall 1.7-2.9 · exhale 2.9-4.1 · sweep down 4.1-6
let THREE, r, scene, cam, rig, kit, Q, P0;
const mir = (v) => [v[0], -v[1], -v[2]];
const smooth = (k) => k * k * (3 - 2 * k);              // C1 ease
const smoother = (k) => k * k * k * (k * (k * 6 - 15) + 10); // C2 ease (zero velocity + accel at ends)

// legs: knee flex k (rad); hip/ankle split it so the thigh/shin stay stacked and the sole stays flat
const legs = (k) => ({
  hipL: [-k * 0.5, 0, 0.035], hipR: [-k * 0.5, 0, -0.035],
  kneeL: [k, 0, 0], kneeR: [k, 0, 0],
  ankleL: [-k * 0.5, 0, -0.035], ankleR: [-k * 0.5, 0, 0.035],
});
const arms = (sh, el, wr, hand) => ({
  shoulderL: sh, shoulderR: mir(sh), elbowL: el, elbowR: mir(el), wristL: wr, wristR: mir(wr), handL: hand, handR: hand,
});
const D = 0.0174533;
const HAND_REST = [0.3, 0.24, 0.15], HAND_OPEN = [0.12, 0.1, 0.1];
const trunk = { hips: [0, 0, 0], spine: [0.0, 0, 0], chest: [0.0, 0, 0], neck: [0.02, 0, 0], head: [-0.02, 0, 0] };

// Left upper arm from a direction + twist (the right one is mirrored): a = elevation from hanging (deg, 180 = straight up,
// >180 crosses the midline), pl = plane of elevation (deg forward of the frontal plane; 30 = scapular plane),
// tw = external rotation (deg; 0 = palm to the thigh, 90 = palm forward at rest). Returns the joint's Euler XYZ, which is
// what setPose wants (Euler applied on top of the rest frame, arm hanging along -Y, left arm on +x, facing +z).
let K;
function armEuler(a, pl, tw, f = 0) { // f = extra tilt (deg) about the rest frame's x
  const A = a * D, Pl = pl * D;
  const dir = new THREE.Vector3(Math.sin(A) * Math.cos(Pl), -Math.cos(A), Math.sin(A) * Math.sin(Pl)).normalize().applyAxisAngle(new THREE.Vector3(1, 0, 0), f * D);
  const qs = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
  const qt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), tw * D);
  const e = new THREE.Euler().setFromQuaternion(qs.multiply(qt), 'XYZ');
  return [e.x, e.y, e.z];
}
function buildKeys() {
  const ARM = (Q.get('arm') || '').split(';').map((s) => s.split(',').map(Number));
  const ov = (i, d) => (ARM[i] && ARM[i].length >= 3 && !ARM[i].some(isNaN) ? ARM[i] : d);
  const [rA, sA, oA, tA, eA] = [ov(0, [1, 0, 8]), ov(1, [95, 30, 92]), ov(2, [172, 18, 60, 0]), ov(3, [175, 16, 62, 0]), ov(4, [173, 18, 60, 0])];
  const EL = (Q.get('el') || '').split(',').map(Number); const el = (i, d) => (isFinite(EL[i]) && Q.get('el') ? EL[i] : d) * D;
  const [eR, eS, eO, eT, eE] = [el(0, 7), el(1, 16), el(2, 6), el(3, 3), el(4, 5)]; // soft elbows: bent on the arc, long overhead
  K = {
    rest: { ...trunk, ...legs(5 * D), ...arms(armEuler(...rA), [-eR, 0, 0], [0, 0, 0], HAND_REST) },
    side: { ...trunk, ...legs(5 * D), ...arms(armEuler(...sA), [-eS, 0, 0], [0, 0, 0], HAND_OPEN) },
    over: { ...trunk, ...legs(5 * D), ...arms(armEuler(...oA), [-eO, 0, 0], [0, 0, 0], HAND_OPEN) },
    tall: { ...trunk, ...legs(3 * D), ...arms(armEuler(...tA), [-eT, 0, 0], [0, 0, 0], HAND_OPEN), neck: [0.0, 0, 0], head: [-0.01, 0, 0] },
    exh: { ...trunk, ...legs(5 * D), ...arms(armEuler(...eA), [-eE, 0, 0], [0, 0, 0], HAND_OPEN) },
  };
  // arm parameters per key: in-between frames interpolate these (not the joint quaternions), so both arms stay
  // exact mirror images and the hand travels the side arc of the reference
  for (const [k, v] of [['rest', rA], ['side', sA], ['over', oA], ['tall', tA], ['exh', eA]]) K[k].A = [v[0], v[1], v[2], v[3] || 0];
}
function seg(a, b, k) {
  const p = rig.lerpPose(a, b, k);
  const A = a.A.map((x, i) => x + (b.A[i] - x) * k);
  const e = armEuler(...A);
  p.shoulderL = e; p.shoulderR = mir(e);
  return p;
}

// C1 arc through three keys (u 0..2): cubic Hermite per number with Catmull tangents, so the speed is continuous
// when the hand passes 'side' (the two chained lerps had a velocity kink there and the palm twist reversed abruptly).
function herm(p0, p1, m0, m1, s) {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1;
}
function arc(a, b, c, u) {
  const first = u < 1, s = first ? u : u - 1;
  const f = (x, y, z) => { // x,y,z = values at a,b,c
    const mB = (z - x) / 2, mA = (y - x), mC = (z - y); // one-sided tangents at the ends (the ends are eased by smoother)
    return first ? herm(x, y, mA, mB, s) : herm(y, z, mB, mC, s);
  };
  const p = rig.lerpPose(first ? a : b, first ? b : c, s); // trunk/legs (identical in all keys) + root
  for (const j of ['elbowL', 'wristL', 'handL', 'handR']) if (a[j] && b[j] && c[j]) p[j] = a[j].map((x, i) => f(x, b[j][i], c[j][i]));
  p.elbowR = mir(p.elbowL); p.wristR = mir(p.wristL);
  const e = armEuler(...a.A.map((x, i) => f(x, b.A[i], c.A[i])));
  p.shoulderL = e; p.shoulderR = mir(e);
  return p;
}

function poseAt(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  // sweep up (0..1.4) and down (4.2..6.0) are one continuous arc each: a single ease over the whole arc,
  // passing through 'side' without stopping (Catmull-like: two slerps chained on a shared eased parameter)
  if (t < T1) {
    const u = smoother(t / T1) * 2; // 0..2 over rest->side->over
    return arc(K.rest, K.side, K.over, u);
  }
  if (t < T2) return seg(K.over, K.tall, smooth((t - T1) / (T2 - T1)));
  if (t < T3) return seg(K.tall, K.exh, smooth((t - T2) / (T3 - T2)));
  const u = smoother((t - T3) / (LOOP - T3)) * 2; // exh -> side -> rest, zero velocity at both ends (seam)
  return arc(K.exh, K.side, K.rest, u);
}
// breath 0..1: inhale 1.4->2.8, exhale 2.8->4.2 (chest widens, no rib flare = no chest pitch)
const breath = (t) => (t < T1 || t > T3 ? 0 : Math.sin(Math.PI * (t - T1) / (T3 - T1)) ** 2);

function frame(lt) {
  let t = Q.get('kf') != null ? parseFloat(Q.get('kf')) : lt;
  t = ((t % LOOP) + LOOP) % LOOP;
  let pose = poseAt(t);
  if (P0) pose = { ...pose, ...P0 };
  const g = rig.groundPose(pose);
  rig.setPose(g);
  const b = breath(t);
  rig.bones.chest.scale.set(1 + 0.03 * b, 1, 1 + 0.018 * b);
  rig.group.updateMatrixWorld(true);
  kit.update();
  // camera: 3/4 front, slow drift +-1 deg (periodic, returns at the loop point)
  const yaw = parseFloat(Q.get('yaw') || '0.6') + 0.018 * Math.sin((2 * Math.PI * t) / LOOP);
  const d = parseFloat(Q.get('d') || '6.6'), ty = parseFloat(Q.get('ty') || '1.19'), cy = parseFloat(Q.get('cy') || '0.98');
  cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d);
  cam.lookAt(0, ty, 0);
  r.render(scene, cam);
}

// The body's cavity ink (baked per vertex in the bind pose, arms 35 deg out) marks the armpit as a deep crease.
// With the arms overhead that crease opens up and the baked ink shows as two black blobs under the arms.
// Scene-local fix (this rig instance only): fade the cavity/seam ink out inside the axilla box.
// Debug: &pit=0 disables it, &pit=dbg paints the affected vertices.
function openArmpits() {
  if (Q.get('pit') === '0') return;
  const g = rig.meshes.body.geometry, pos = g.attributes.position, cav = g.attributes.cav, seam = g.attributes.seam;
  const ss = (a, b, x) => { const k = Math.min(Math.max((x - a) / (b - a), 0), 1); return k * k * (3 - 2 * k); };
  const box = (x, a, b, f) => ss(a - f, a, x) * (1 - ss(b, b + f, x));
  let hit = 0;
  for (let v = 0; v < pos.count; v++) {
    const x = Math.abs(pos.getX(v)), y = pos.getY(v), z = pos.getZ(v);
    const m = box(x, 0.115, 0.235, 0.03) * box(y, 1.24, 1.43, 0.04) * box(z, -0.085, 0.07, 0.03);
    if (m <= 0) continue;
    hit++;
    if (Q.get('pit') === 'dbg') { cav.setX(v, 0); continue; }
    cav.setX(v, cav.getX(v) + (1 - cav.getX(v)) * m);
    if (seam) seam.setX(v, seam.getX(v) + (1 - seam.getX(v)) * m);
  }
  cav.needsUpdate = true; if (seam) seam.needsUpdate = true;
  if (Q.get('pit')) console.warn('[pit] vertices', hit);
}

function glowTexture(W, H) {
  const cv = document.createElement('canvas'); cv.width = W / 4; cv.height = H / 4;
  const g = cv.getContext('2d'), w = cv.width, h = cv.height;
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, w, h);
  // one blue radial glow behind the upper body (centre of the 4:5 crop is y=960)
  const cx = w / 2, cy = h * 0.4, rr = w * 0.75;
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
  gr.addColorStop(0, 'rgba(31,99,214,0.42)'); gr.addColorStop(0.45, 'rgba(31,99,214,0.16)'); gr.addColorStop(1, 'rgba(31,99,214,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    if (Q.get('p')) {
      P0 = JSON.parse(Q.get('p'));
      for (const [a, b] of [['shoulderL', 'shoulderR'], ['elbowL', 'elbowR'], ['wristL', 'wristR']]) if (P0[a] && !P0[b]) P0[b] = mir(P0[a]);
    }
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = glowTexture(ctx.W, ctx.H);
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 60);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig; buildKeys();
    openArmpits();
    { const mat = createMat(THREE, { uniforms: rig.uniforms, w: 1.0, l: 0.8, color: '#2B3A63' }); scene.add(mat); rig.group.position.y = mat.userData.top; } // same studio mat as the other moves
    cam.position.set(4, 1, 5.8); cam.lookAt(0, 1.08, 0);
    kit.prewarm(r, cam);
  },
  frame,
};
