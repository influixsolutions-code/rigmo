// App exercise loop: HALF-KNEELING HIP FLEXOR STRETCH (app id "hipflexor"). Hold move, 4.0 s seamless loop.
// Reference: app/ex-ref/hipflexor/REF.md (E3 Rehab side view = primary, HSS 3D profile, Reinold PPT coaching).
// Timeline: 0-0.8 tuck (posterior pelvic tilt, squeeze the back glute), 0.8-1.6 small forward shift (~6 cm),
// 1.6-2.4 exhale / settle, 2.4-3.2 inhale, 3.2-4.0 release back to the tall kneel (frame(4) == frame(0)).
// Rig faces +z, camera on -x (pure profile, facing right on screen). Right leg kneels (near the camera), left foot in front.
// Motion model (per frame, pure function of t):
//   drivers W (back thigh world extension from vertical), tilt (pelvis, + anterior), breath.
//   Back leg: thigh at W, shin sloping up ~SUP from the knee to the tucked toes; the root is re-solved every frame so the
//   back knee stays on ONE spot of the mat (z) with the joggers resting ON the mat (KNEE_LIFT over the skin measure),
//   then the foot pitch is bisected so the shoe tip just touches the mat (toes tucked). Front leg: 2-bone IK of the
//   hip onto a fixed front ankle point, foot flat (heel down the whole time). Hands on hips by a small IK in the
//   pelvis frame, solved at both tilt extremes in init and blended by tilt.
// Debug query: &t=<s> fixed time · &yaw= &cy= &d= &ty= &tz= camera · &chk=1 logs contacts per 0.2 s
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

const LOOP = 4.0, D2R = Math.PI / 180;
let KNEE_LIFT = 0.004;     // checked on the low side close-up: the measured joggers' lowest point + 4 mm = cloth just ON the mat
const TOE_LIFT = 0.003, FOOT_LIFT = 0.002;    // shoes are sampled directly; tiny lift so the outline does not cut into the mat
let PHI = 75 * D2R;         // back foot world pitch (toes down from horizontal-forward): toes tucked, foot near vertical, heel up, sole facing back (form-v2; 40 read as an unnatural half-pointed foot)
let THREE, r, scene, cam, rig, kit, Q, B, MT = 0;
let LTH = 0.415, LSH = 0.412, KZ = -0.2, AL = null, ARMS = null, SH = {};

// keyframes (deg / cm): W = back thigh world extension (hip ext - posterior tilt), tilt = pelvis (+ anterior)
const KT = [0, 0.8, 1.6, 2.4, 3.2, 4.0];
// v5: ~2x the earlier range (review: the 4 s loop read as frozen) -> clear tuck + ~10 cm forward shift of the pelvis
const KW = [-4, 2, 11, 13, 11, -4];
const KTILT = [6, -15, -15, -16, -15, 6];
const KBR = [0, 0, 0, -0.5, 0.6, 0];        // breath: chest down on the exhale, up on the inhale
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
function key(arr, t) {
  for (let i = 0; i < KT.length - 1; i++) if (t <= KT[i + 1]) return lerp(arr[i], arr[i + 1], sine((t - KT[i]) / (KT[i + 1] - KT[i])));
  return arr[arr.length - 1];
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const gp = (j) => rig.group.worldToLocal(B[j].getWorldPosition(V()));

// planar 2-bone IK (group y/z): hip -> ankle target, knee points forward; returns world thigh angle and knee flexion
function ik2(hip, ty, tz) {
  const dy = ty - hip.y, dz = tz - hip.z;
  let L = Math.hypot(dy, dz); L = Math.min(L, (LTH + LSH) * 0.99995);
  const dir = Math.atan2(-dz, -dy);
  const K = Math.PI - Math.acos(clamp((LTH * LTH + LSH * LSH - L * L) / (2 * LTH * LSH), -1, 1));
  const thigh = dir - Math.acos(clamp((LTH * LTH + L * L - LSH * LSH) / (2 * LTH * L), -1, 1));
  return { thigh, K };
}

function trunk(tilt, br) {
  // posterior tilt = lumbar flexion: the pelvis tips back, the spine / chest counter-rotate so the trunk stays tall
  return {
    hips: [tilt, 0, 0], spine: [-tilt * 0.7, 0, 0], chest: [-tilt * 0.3 - br * 0.012, 0, 0],
    neck: [br * 0.006, 0, 0], head: [0.02 + br * 0.006, 0, 0],
    handL: [0.1, 0.05, 0.1], handR: [0.1, 0.05, 0.1],
  };
}

function armsFor(tilt) {
  const k = clamp((tilt - ARMS.t0) / (ARMS.t1 - ARMS.t0));
  const o = {};
  for (const j of ['shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR']) o[j] = ARMS.a[j].map((x, i) => lerp(x, ARMS.b[j][i], k));
  return o;
}

// full pose for drivers; ankleZ: front ankle target (group z) when known
function solve(W, tilt, br, withArms = true) {
  const p = { ...trunk(tilt, br), ...(withArms && ARMS ? armsFor(tilt) : {}) };
  const S = 100 * D2R;                     // back shin world angle from straight down (backwards), solved below
  p.hipR = [W - tilt, 0, -0.03]; p.kneeR = [S - W, 0, 0];
  p.ankleR = [PHI - S, 0, 0];
  p.hipL = [-1.4 - tilt, 0, 0.03]; p.kneeL = [1.4, 0, 0]; p.ankleL = [0, 0, 0];
  // 1) root: back knee on its spot, joggers resting on the mat
  p.root = { x: 0, y: 0, z: 0 };
  const m = rig.measure(p);
  rig.setPose(p);
  const kz = gp('kneeR').z;
  p.root = { x: 0, y: KNEE_LIFT - m.y.kneeR, z: KZ - kz };
  rig.setPose(p);
  // 2) front leg onto the fixed ankle point, foot flat
  if (AL) {
    const hip = gp('hipL');
    const s = ik2(hip, AL.y, AL.z);
    p.hipL = [s.thigh - tilt, 0, 0.03]; p.kneeL = [s.K, 0, 0]; p.ankleL = [-(s.thigh + s.K), 0, 0];
  }
  // 3) back foot: world foot pitch PHI fixed (toes tucked, sole facing back); bisect the shin slope so the shoe's
  //    lowest point just touches the mat. The knee spot is re-solved inside the loop (the shin slope moves the root).
  let lo = 90 * D2R, hi = 140 * D2R;
  const place = (Sx) => {
    p.kneeR = [Sx - W, 0, 0]; p.ankleR = [PHI - Sx, 0, 0];
    p.root = { x: 0, y: 0, z: 0 };
    const m0 = rig.measure(p); rig.setPose(p);
    p.root = { x: 0, y: KNEE_LIFT - Math.min(m0.y.kneeR, m0.y.hipR), z: KZ - gp('kneeR').z };
    return rig.measure(p);
  };
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2, mm = place(mid);
    if (mm.y.ankleR > TOE_LIFT) hi = mid; else lo = mid;   // bigger S = shin rises more behind the knee = toe higher
  }
  place((lo + hi) / 2);
  rig.setPose(p);
  if (AL) {
    // front foot: IK onto the ankle target, then correct the target on the real shoe surface (sole on the mat,
    // toe tip on a fixed z: no sinking, no sliding)
    const hip = gp('hipL');
    let ty = AL.y, tz = AL.z;
    for (let it = 0; it < 3; it++) {
      const s = ik2(hip, ty, tz);
      p.hipL = [s.thigh - tilt, 0, 0.03]; p.kneeL = [s.K, 0, 0]; p.ankleL = [-(s.thigh + s.K), 0, 0];
      if (AL.toe == null) break;
      const mf = rig.measure(p);
      ty -= mf.y.ankleL - FOOT_LIFT; tz -= mf.zMax.ankleL - AL.toe;
    }
  }
  p._S = (lo + hi) / 2;
  rig.setPose(p);
  return p;
}

// hands on hips: palm onto a point on the hip crest (hips frame), coordinate descent on shoulder xyz + elbow
function reachHand(pose, S, target, init) {
  const mir = S === 'R', sh = 'shoulder' + S, el = 'elbow' + S;
  const tl = mir ? [-target[0], target[1], target[2]] : target;
  const mA = (v) => [v[0], -v[1], -v[2]];
  const build = (v) => ({ ...pose, [sh]: mir ? mA(v) : [v[0], v[1], v[2]], [el]: [v[3], 0, 0] });
  const v1 = V(), v2 = V(), v3 = V();
  const cost = (v) => {
    rig.setPose(build(v));
    B.hips.localToWorld(v1.set(...tl)); B['wrist' + S].localToWorld(v2.set(0, -0.05, 0));
    let c = v2.distanceToSquared(v1);
    B[el].getWorldPosition(v3); B.hips.worldToLocal(v3);
    c += Math.max(0, v3.z - 0.0) ** 2 * 4 + Math.max(0, 0.27 - Math.abs(v3.x)) ** 2 * 4;
    c += (v[3] > 0.1 ? (v[3] - 0.1) ** 2 : 0) + 0.0004 * (v[3] < -2.5 ? (v[3] + 2.5) ** 2 : 0);
    return c;
  };
  let x = init.slice(), c0 = cost(x), step = 0.25;
  for (let it = 0; it < 120 && step > 0.001; it++) {
    let imp = false;
    for (let i = 0; i < 4; i++) for (const dd of [step, -step]) { const y = x.slice(); y[i] += dd; const c = cost(y); if (c < c0) { c0 = c; x = y; imp = true; } }
    if (!imp) step *= 0.5;
  }
  return { pose: build(x), v: x, err: Math.sqrt(c0) };
}
function handsAt(tilt) {
  const p = solve(-3 * D2R, tilt, 0, false);
  const hl = reachHand(p, 'L', [0.17, 0.03, 0.0], [0.3, -0.6, 0.55, -1.7]);
  const hr = reachHand(hl.pose, 'R', [0.17, 0.03, 0.0], [0.3, -0.6, 0.55, -1.7]);
  console.warn('[hipflexor] hands err', hl.err.toFixed(3), hr.err.toFixed(3));
  return { shoulderL: hr.pose.shoulderL, elbowL: hr.pose.elbowL, shoulderR: hr.pose.shoulderR, elbowR: hr.pose.elbowR, wristL: [0.1, 0, -0.25], wristR: [0.1, 0, 0.25] };
}

function bg(W, H) {
  const c = document.createElement('canvas'); c.width = W / 2; c.height = H / 2; const g = c.getContext('2d');
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, c.width, c.height);
  const rg = g.createRadialGradient(c.width * 0.5, c.height * 0.45, 0, c.width * 0.5, c.height * 0.45, c.width * 0.75);
  rg.addColorStop(0, 'rgba(46,110,230,0.42)'); rg.addColorStop(0.45, 'rgba(30,80,190,0.16)'); rg.addColorStop(1, 'rgba(11,26,58,0)');
  g.fillStyle = rg; g.fillRect(0, 0, c.width, c.height);
  const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; return tx;
}

function blob(tex, sx, sz, op) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: op, polygonOffset: true, polygonOffsetFactor: -2 }));
  m.rotation.x = -Math.PI / 2; m.scale.set(sx, sz, 1); m.renderOrder = 1; scene.add(m); return m;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = bg(ctx.W, ctx.H);
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig; B = rig.bones;
    // camera on -x (Rig's right side): key light from the camera side, lime rim behind
    kit.key.position.set(-3.0, 3.1, 2.4); kit.rim.position.set(3.0, 1.4, -2.2);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    { const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 1.55, color: '#2B3A63' }); mat.position.z = 0.0; scene.add(mat); MT = mat.userData.top; rig.group.position.y = MT; }
    if (Q.get('kl')) KNEE_LIFT = parseFloat(Q.get('kl'));
    if (Q.get('phi')) PHI = parseFloat(Q.get('phi')) * D2R;
    rig.setPose({});
    LTH = gp('kneeR').distanceTo(gp('hipR')); LSH = gp('kneeR').distanceTo(gp('ankleR'));
    const ANK0 = gp('ankleL');
    // back knee spot: chosen so the whole body (back toes .. front toes) is centred on the mat / origin
    KZ = parseFloat(Q.get('kz') || '-0.03');
    // front ankle: at t = 0 the front shin leans ~5 deg forward (front knee stacked over the ankle)
    for (let pass = 0; pass < 2; pass++) {
      const p = solve(KW[0] * D2R, KTILT[0] * D2R, 0, false);
      const hip = gp('hipL');
      const lean = parseFloat(Q.get('lean') || '0') * D2R;
      // knee on a circle of LTH around the hip, ankle LSH below-behind the knee at ANK0.y
      const ky = ANK0.y + LSH * Math.cos(lean);
      const kzz = hip.z + Math.sqrt(Math.max(0, LTH * LTH - (ky - hip.y) ** 2));
      AL = { y: ANK0.y, z: kzz - LSH * Math.sin(lean) };
      if (pass === 1) { const mf = rig.measure(solve(KW[0] * D2R, KTILT[0] * D2R, 0, false)); AL.toe = mf.zMax.ankleL; }
      console.warn('[hipflexor] LTH', LTH.toFixed(3), 'LSH', LSH.toFixed(3), 'hip', hip.y.toFixed(3), hip.z.toFixed(3), 'AL', AL.y.toFixed(3), AL.z.toFixed(3), 'root', JSON.stringify(p.root));
    }
    // hands on hips at both tilt extremes
    ARMS = { t0: -16 * D2R, t1: 6 * D2R, a: handsAt(-16 * D2R), b: handsAt(6 * D2R) };
    // soft contact shadows
    {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, 'rgba(2,6,20,0.92)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.5)'); gr.addColorStop(1, 'rgba(3,8,24,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(cv);
      SH.knee = blob(tex, 0.16, 0.2, 0.85); SH.shin = blob(tex, 0.15, 0.42, 0.5); SH.toe = blob(tex, 0.14, 0.14, 0.85); SH.front = blob(tex, 0.2, 0.36, 0.8);
    }
    if (Q.get('chk')) {
      const rows = [];
      for (let i = 0; i <= 20; i++) {
        const t = i * 0.2, p = solve(key(KW, t) * D2R, key(KTILT, t) * D2R, key(KBR, t));
        const m = rig.measure(p);
        rig.setPose(p);
        const h = gp('hipR'), kL = gp('kneeL'), aL = gp('ankleL');
        const fsh = Math.atan2(kL.z - aL.z, kL.y - aL.y) / D2R;
        rows.push(`${t.toFixed(1)} kneeR${m.y.kneeR.toFixed(3)} toeR${m.y.ankleR.toFixed(3)} footL${m.y.ankleL.toFixed(3)} hipZ${h.z.toFixed(3)} hipY${h.y.toFixed(3)} kneeRz${gp('kneeR').z.toFixed(3)} fShin${fsh.toFixed(1)} fKnee${(p.kneeL[0] / D2R).toFixed(0)} bShin${(p._S / D2R).toFixed(1)} bAnk${(p.ankleR[0] / D2R).toFixed(0)} min${m.minY.toFixed(3)}`);
      }
      console.warn('[chk]\n' + rows.join('\n'));
    }
    rig.setPose({});
    kit.prewarm(r, cam);
    // optional handles for host scenes (reel07): rig / scene / renderer; frame() calls this.camHook(cam) before rendering if set
    this.rig = rig; this.scene = scene; this.renderer = r; this.kit = kit;
  },
  frame(lt) {
    const t0 = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const t = ((t0 % LOOP) + LOOP) % LOOP;
    const p = solve(key(KW, t) * D2R, key(KTILT, t) * D2R, key(KBR, t));
    rig.setPose(p);
    kit.update();
    // shadows: the default floor shadow spans the whole kneeling base; small dark blobs at each contact
    const y = MT + 0.002;
    const kR = rig.group.localToWorld(gp('kneeR')), aR = rig.group.localToWorld(gp('ankleR')), aL = rig.group.localToWorld(gp('ankleL'));
    const toeZ = rig.group.localToWorld(V(0, 0, rig.measure(p).z.ankleR)).z; rig.setPose(p);
    SH.knee.position.set(kR.x, y, kR.z + 0.01);
    SH.shin.position.set((kR.x + aR.x) / 2, y, (kR.z + aR.z) / 2);
    SH.toe.position.set(aR.x, y, toeZ + 0.03);
    SH.front.position.set(aL.x, y, aL.z + 0.07);
    kit.shadow.position.set(0, y - 0.001, (toeZ + aL.z + 0.2) / 2); kit.shadow.scale.set(0.6, (aL.z + 0.2 - toeZ) + 0.35, 1); kit.shadow.rotation.set(-Math.PI / 2, 0, 0);
    const yaw = parseFloat(Q.get('yaw') || String(-Math.PI / 2)), dist = parseFloat(Q.get('d') || '5.2');
    const ty = parseFloat(Q.get('ty') || '0.66'), cy = parseFloat(Q.get('cy') || '1.05'), tz = parseFloat(Q.get('tz') || '0.0');
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (this.camHook) this.camHook(cam);
    r.render(scene, cam);
  },
};
