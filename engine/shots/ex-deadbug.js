// App exercise loop: DEAD BUG (app id "deadbug"). Seamless 4.8 s loop = 2 reps:
//   0.0-1.2 reach R arm + L leg · 1.2-1.6 hold · 1.6-2.4 back to tabletop · 2.4-4.8 mirror (L arm + R leg).
// Form from PT reference clips (Hinge Health side view): tabletop 90/90, arms vertical; full reach = arm ~170 deg
// overhead with the hand hovering, opposite leg long with the heel ~10-15 cm above the mat; lower back stays down.
// Camera: side profile (head to screen right), ~12 deg above the mat, fixed. Subject kept inside the centre band so
// the 4:5 master (centre 1080x1350 of the 1080x1920 canvas) also crops to 1:1 and 16:9.
// t-shot only runs 0..1.6 s, so the loop is rendered in 3 chunks: ?shot=ex-deadbug&off=0 | 1.6 | 3.2
// Debug: &t=<s> fixed loop time · &yaw= &cy= &d= camera overrides
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const LOOP = 4.8;
const HIP_EXT = 0.3, KNEE_EXT = 0.26, ABD = 0.06; // ABD: a little shoulder abduction on the overhead arm (natural path, less armpit pinch) // full reach: thigh ~26 deg above the floor line, knee soft ~14 deg (reference)
let THREE, r, scene, cam, rig, kit, Q, TT, RA, RB, matTop;

const mirrorArm = (v) => [v[0], -v[1], -v[2]];
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const bisect = (f, lo, hi, it = 22) => {
  let flo = f(lo);
  for (let i = 0; i < it; i++) { const m = (lo + hi) / 2, fm = f(m); if ((fm > 0) === (flo > 0)) { lo = m; flo = fm; } else hi = m; }
  return (lo + hi) / 2;
};
const low = (m, js) => Math.min(...js.map((j) => m.y[j]));
const TRUNK = ['hips', 'spine', 'chest', 'neck', 'head'];

function buildPoses() {
  const LY = -Math.PI / 2;
  // tabletop: hips 90, knees 90 (shins parallel to the floor), arms straight up, chin lightly tucked, pelvis tucked
  TT = {
    root: { rx: LY, z: rig.LYING_Z }, hips: [-0.07, 0, 0], spine: [0.02, 0, 0], neck: [0.1, 0, 0], head: [0.04, 0, 0],
    shoulderL: [-Math.PI / 2, 0, 0.03], shoulderR: mirrorArm([-Math.PI / 2, 0, 0.03]), elbowL: [-0.03, 0, 0], elbowR: [-0.03, 0, 0],
    wristL: [0, 0, 0], wristR: [0, 0, 0],
    hipL: [-Math.PI / 2 + 0.03, 0, 0.07], hipR: [-Math.PI / 2 + 0.03, 0, -0.07], kneeL: [Math.PI / 2, 0, 0], kneeR: [Math.PI / 2, 0, 0],
    ankleL: [-0.12, 0, 0], ankleR: [-0.12, 0, 0],
    handL: [0.3, 0.25, 0.2], handR: [0.3, 0.25, 0.2],
  };
  // reach side S (arm) + opposite leg O. Arm: sagittal flexion until the hand hovers ~6 cm above the mat.
  // Leg: knee soft (~12 deg), hip extended until the heel hovers ~12 cm above the mat.
  const mk = (S, sF, hF) => {
    const O = S === 'R' ? 'L' : 'R', sg = S === 'R' ? -1 : 1;
    return {
      ...TT,
      ['shoulder' + S]: [-sF, 0, ABD * sg], ['elbow' + S]: [-0.02, 0, 0], ['wrist' + S]: [0.1, 0, 0], ['hand' + S]: [0.12, 0.1, 0.08],
      ['hip' + O]: [-hF, 0, 0.05 * -sg], ['knee' + O]: [KNEE_EXT, 0, 0], ['ankle' + O]: [0.08, 0, 0],
    };
  };
  const solve = (S) => {
    const O = S === 'R' ? 'L' : 'R';
    const base = rig.measure(TT), floor = low(base, TRUNK);
    const s = bisect((x) => { const m = rig.measure(mk(S, x, Math.PI / 2)); return low(m, ['wrist' + S]) - floor - (+(Q.get('hh') || 0.07)); }, 2.4, 3.3);
    const h = HIP_EXT;
    const mm = rig.measure(mk(S, s, h));
    console.warn('[deadbug] side', S, 'shoulder flex deg', (s * 180 / Math.PI).toFixed(1), 'hip flex deg', (h * 180 / Math.PI).toFixed(1), 'heel above floor', (low(mm, ['ankle' + O]) - floor).toFixed(3), 'hand above floor', (low(mm, ['wrist' + S]) - floor).toFixed(3));
    return mk(S, s, h);
  };
  RA = solve('R'); RB = solve('L');
}

// loop time -> pose (reach 1.2 s sine ease, 0.4 s hold, 0.8 s return; per side 2.4 s)
function poseAt(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  const side = t < 2.4 ? RA : RB, u = t < 2.4 ? t : t - 2.4;
  let k;
  if (u < 1.2) k = 0.75 * sine(u / 1.2) + 0.25 * sine(sine(u / 1.2));
  else if (u < 1.6) k = 1;
  else k = 1 - sine((u - 1.6) / 0.8);
  return rig.groundPose(rig.lerpPose(TT, side, k));
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    // app background: navy with one soft blue radial glow behind the subject (no grain: keeps the H.264 small)
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 50%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    // light mirrored in x: the camera sits on +x (head to screen right), so the key comes from the camera side
    kit.key.position.set(2.5, 3.1, 3.1); kit.rim.position.set(-3.4, 1.3, -1.6);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 2.45, color: '#2B3A63' });
    mat.position.z = 0.1; scene.add(mat); matTop = mat.userData.top;
    rig.group.position.y = matTop;
    buildPoses();
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt + parseFloat(Q.get('off') || '0');
    rig.setPose(poseAt(t));
    kit.update();
    const yaw = parseFloat(Q.get('yaw') || String(Math.PI / 2 - 0.2)), d = parseFloat(Q.get('d') || '8.4');
    const ty = parseFloat(Q.get('ty') || '0.3'), tz = parseFloat(Q.get('tz') || '-0.35'), cy = parseFloat(Q.get('cy') || '1.55');
    cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
