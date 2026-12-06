// App exercise loop: STANDING CHIN TUCK, CLEAN SIDE PROFILE, NO WALL (app id "chintuck"). v8 (owner: "da, din profil").
// Seamless loop = ONE rep of 5.0 s: glide back 1.0 s, hold 2.0 s, release 1.0 s, relaxed 1.0 s (eased, t = 0 equals t = 5).
// Reference (app/ex-ref/chintuck/REF.md): E3 Rehab (profile, angles); the wall versions (OrthoRI, Heafner) are dropped.
// Rig stands tall on the mat (feet hip-width, knees soft, arms relaxed at the sides), faces +z; camera on -x (pure 90 deg
// profile, Rig facing right on screen), framed head to the waistband so the head is large and sits in the upper third.
// Motion model: only neck and head move; trunk / shoulders still (the slow breath is belly only).
//   relaxed (k = 0): slight forward head posture, ear ahead of the shoulder; full tuck (k = 1): ear over the shoulder joint,
//   long neck. Neck bone drives (N0 -> N1), the head bone counter-rotates so the gaze stays EXACTLY level the whole time
//   (world head pitch 0: no nod, no tilt) -> the head glides straight back. N1 is solved in init so the ear sits over the
//   shoulder at full tuck; N0 = N1 + TUCK where TUCK is solved so the chin travels CHIN_CM straight back.
//   bash out/ex-encode.sh chintuck 5 1.5
// Debug: &t=<s> fixed loop time · &yaw= &d= &ty= &cy= &tz= &fov= camera · &cm= chin travel (cm) · &eo= ear offset at tuck (m) · &wx= &wy= &wz= wrists
//   &rep=1 logs angles / chin + ear + shoulder positions
import { renderer3, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const LOOP = 5.0;
const D = Math.PI / 180;
let THREE, r, scene, cam, rig, kit, Q, BASE, TRUNK = 0;
let SHADOWS = [], CHIN, EAR;
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
const mix = (a, b, k) => a + (b - a) * k;
const pW = (b) => b.getWorldPosition(new THREE.Vector3());
const bis = (f, lo, hi, it = 20) => { let flo = f(lo); for (let i = 0; i < it; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; } return (lo + hi) / 2; };

// tuck amount over the loop (ONE rep): 0 relaxed .. 1 full tuck, eased (sine in-out) so the head glides, never snaps
const T_IN = 1.0, T_HOLD = 2.0, T_OUT = 1.0;
function tuck(t) {
  t = ((t % LOOP) + LOOP) % LOOP;
  if (t < T_IN) return sine(t / T_IN);
  if (t < T_IN + T_HOLD) return 1;
  if (t < T_IN + T_HOLD + T_OUT) return 1 - sine((t - T_IN - T_HOLD) / T_OUT);
  return 0;
}

const P = (k) => +(Q.get(k) ?? NaN);
let N0, N1;

// base (constant) pose with neck n and the head pitched so the world gaze is level
const withNeck = (n) => ({ ...BASE, neck: [n, 0, 0], head: [-TRUNK - n, 0, 0] });
function poseAt(t) {
  const k = tuck(t), n = mix(N0, N1, k);
  // calm breathing: one slow breath per loop (belly only, so the shoulders stay still)
  const br = 0.5 - 0.5 * Math.cos(2 * Math.PI * (((t % LOOP) + LOOP) % LOOP) / LOOP);
  return { p: { ...withNeck(n), belly: 0.95 + 0.03 * br }, k, n };
}

// group-space positions of the markers for neck n
function marks(n) {
  rig.setPose(withNeck(n)); rig.group.updateMatrixWorld(true);
  const g = (o) => rig.group.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
  return { chin: g(CHIN), ear: g(EAR), sh: g(rig.bones.shoulderR) };
}

function buildBase() {
  const hip = -0.01, knee = 0.04, hp = -0.03, sp = 0.01, ch = 0.0;
  const p = {
    belly: 0.95,
    hips: [hp, 0, 0], spine: [sp, 0, 0], chest: [ch, 0, 0], neck: [0.2, 0, 0], head: [-0.2, 0, 0],
    hipL: [hip, 0, 0.03], hipR: [hip, 0, -0.03], kneeL: [knee, 0, 0], kneeR: [knee, 0, 0],
    ankleL: [-(hp + hip + knee), 0, -0.03], ankleR: [-(hp + hip + knee), 0, 0.03],
    // arms relaxed at the sides, hands by the thighs
    shoulderL: [0.02, 0, 0.06], shoulderR: [0.02, 0, -0.06], elbowL: [-0.1, 0, 0], elbowR: [-0.1, 0, 0],
    wristL: [0, 0, 0], wristR: [0, 0, 0], handL: [0.3, 0.24, 0.15], handR: [0.34, 0.26, 0.18],
  };
  const wq = (k, d) => (isNaN(P(k)) ? d : P(k));
  p.wristL = [wq('wx', 0), wq('wy', 0), wq('wz', 0)]; p.wristR = [p.wristL[0], -p.wristL[1], -p.wristL[2]];
  const g = rig.groundPose(p, {});
  TRUNK = hp + sp + ch;
  return { ...p, root: g.root };
}

function frame(lt) {
  const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
  const { p, k, n } = poseAt(t);
  if (Q.get('rep')) {
    const m = marks(n);
    console.warn(`[rep] t=${t.toFixed(2)} k=${k.toFixed(2)} neck=${(n / D).toFixed(1)} chin(y,z)=${m.chin.y.toFixed(4)},${m.chin.z.toFixed(4)} ear(y,z)=${m.ear.y.toFixed(4)},${m.ear.z.toFixed(4)} ear-sh=${((m.ear.z - m.sh.z) * 100).toFixed(1)}cm`);
  }
  rig.setPose(p);
  kit.update();
  rig.group.updateMatrixWorld(true);
  const Y0 = rig.group.position.y;
  for (const sh of SHADOWS) {
    const A = pW(rig.bones['ankle' + sh.userData.S]);
    sh.position.set(A.x, Y0 + 0.002, A.z + 0.055); sh.scale.set(0.2, 0.4, 1);
  }
  // pure profile from Rig's right (-x), level camera: head to the waistband, head / neck in the upper third of the app crop
  const yaw = isNaN(P('yaw')) ? -90 * D : P('yaw') * D, d = isNaN(P('d')) ? 2.8 : P('d');
  const ty = isNaN(P('ty')) ? 1.42 : P('ty'), cy = isNaN(P('cy')) ? 1.42 : P('cy'), tz = isNaN(P('tz')) ? 0.0 : P('tz');
  if (!isNaN(P('fov'))) { cam.fov = P('fov'); cam.updateProjectionMatrix(); }
  cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
  r.render(scene, cam);
}

function blobTex(a0, a1) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  rg.addColorStop(0, `rgba(2,6,20,${a0})`); rg.addColorStop(0.55, `rgba(2,6,20,${a1})`); rg.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    // app background: navy with the soft blue radial glow behind the subject (same as the other move loops), centred on
    // the head / shoulders
    const bg = document.createElement('div');
    bg.style.cssText = 'position:absolute;inset:0;background:radial-gradient(70% 30% at 50% 40%, rgba(31,99,214,0.42) 0%, rgba(31,99,214,0.14) 45%, rgba(31,99,214,0) 75%), #0B1A3A';
    root.appendChild(bg);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping; r.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    // camera on -x (Rig's right side): key light from the camera side, lime rim behind (as in the hip flexor loop)
    kit.key.position.set(-3.0, 3.1, 2.4); kit.rim.position.set(3.0, 1.4, -2.2);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 0.9, color: '#2B3A63' });
    mat.position.z = 0.0; scene.add(mat);
    rig.group.position.y = mat.userData.top;
    // markers on the head (rest pose): chin tip, ear
    rig.setPose({}); rig.group.updateMatrixWorld(true);
    const mk = (p) => { const ob = new THREE.Object3D(); rig.bones.head.add(ob); rig.bones.head.worldToLocal(ob.position.copy(rig.group.localToWorld(new THREE.Vector3(...p)))); return ob; };
    CHIN = mk([0, 1.585, 0.06]); EAR = mk([0, 1.67, -0.01]);
    BASE = buildBase();
    // full tuck: ear EO in front of the shoulder joint (0 = stacked); relaxed: chin CM cm further forward
    const EO = isNaN(P('eo')) ? 0.0 : P('eo'), CM = (isNaN(P('cm')) ? 5.5 : P('cm')) / 100;
    N1 = bis((n) => { const m = marks(n); return m.ear.z - m.sh.z - EO; }, -0.8, 0.8);
    const c1 = marks(N1).chin.z;
    N0 = bis((n) => marks(n).chin.z - c1 - CM, N1, N1 + 1.2);
    rig.setPose({});
    if (Q.get('rep')) { const a = marks(N0), b = marks(N1); rig.setPose({}); console.warn('[base]', JSON.stringify(BASE.root), 'trunk', (TRUNK / D).toFixed(1), 'N0', (N0 / D).toFixed(1), 'N1', (N1 / D).toFixed(1), 'chin dz', ((a.chin.z - b.chin.z) * 100).toFixed(1), 'dy', ((a.chin.y - b.chin.y) * 100).toFixed(1), 'ear-sh relaxed', ((a.ear.z - a.sh.z) * 100).toFixed(1)); }
    // contact shadows under each shoe on the mat
    {
      const tex = blobTex(0.95, 0.6);
      SHADOWS = ['L', 'R'].map((S) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
        m.rotation.x = -Math.PI / 2; m.renderOrder = 1; m.userData.S = S; scene.add(m); return m;
      });
    }
    kit.prewarm(r, cam);
  },
  frame,
};
