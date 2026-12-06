// App exercise loop: reverse lunge (app id "lunge"). 4:5 master = centre 1080x1350 of the 1080x1920 canvas (y 285..1635).
// 2 same-side reps x 3.0 s = 6.0 s seamless loop (frame(6.0) == frame(0)). Left leg = front/working leg, right steps back.
// Motion: front foot pinned (root solved every frame), back leg by 2-link IK onto a toe target (lands on the ball of the
// foot, no sliding), hands on hips by a small IK in the hips frame. Pure function of lt.
// Debug: ?shot=ex-lunge&yaw=1.57 (side view) &side=1
import { renderer3, prog, ease, lerp, clamp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat } from '../rig/props.js';

let THREE, r, scene, cam, rig, kit, Q, B, TOE, TOE2, MT = 0;
const REP = 3.0, LOOP = 6.0;
const V = () => new THREE.Vector3();
let ANK_L0, ANK_R0, HIP_R0, LTH, LSH, BALL, SX, HAND0, HIPHAND;

// ---- timeline of one rep (seconds): stand / reach back / toe lands / bottom / pause / drive up / swing / stand
const T_LIFT = 0.12, T_BOT = 1.42, T_HOLD = 1.62, T_SWING = 2.86;
let T_LAND = 0.7, T_PUSH = 2.3;
const sm = (x) => x * x * (3 - 2 * x);                 // smoothstep
const sm5 = (x) => x * x * x * (x * (x * 6 - 15) + 10); // smootherstep

// key values (radians). F = front thigh flexion from vertical (world), S = front shin forward lean, E = back thigh
// extension (world), TILT = pelvis forward tilt, LEAN = extra spine lean
const FB = 1.56, SB = 0.12, TILT_B = 0.2, LEAN_B = 0.14, PHI_B = 1.0, PHI_L = 1.3, E_B = 0.16;
let DL = 0.42;
let Z_TOE = -0.75; // solved in init from the bottom pose (back thigh ~E_B behind vertical, toe on the floor)

// front leg + trunk as a function of "depth" d in 0..1 (0 = standing, 1 = bottom)
function frontAt(d) {
  // thigh rises a bit faster than the shin leans (shin stays near vertical, knee over the laces)
  return { F: FB * d, S: SB * Math.pow(d, 1.3), tilt: TILT_B * d, lean: LEAN_B * d };
}

// depth curve over a rep: one smooth descent T_LIFT..T_BOT, pause, one smooth rise T_HOLD..T_SWING
const dDown = (k) => 0.5 * sm(k) + 0.5 * sm5(k);
function depth(t) {
  if (t < T_LIFT) return 0;
  if (t < T_BOT) return dDown(prog(t, T_LIFT, T_BOT));
  if (t < T_HOLD) return 1;
  if (t < T_SWING) return 1 - dDown(prog(t, T_HOLD, T_SWING));
  return 0;
}
// toe touch-down / lift-off = where the depth crosses DL
const inv = (f, lo, hi) => { for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (f(m) < 0) lo = m; else hi = m; } return (lo + hi) / 2; };
function setContactTimes() {
  T_LAND = inv((t) => depth(t) - DL, T_LIFT, T_BOT);
  T_PUSH = inv((t) => DL - depth(t), T_HOLD, T_SWING);
}

function baseArms() { return {}; }

function buildPose(t) {
  const d = depth(t), f = frontAt(d);
  const p = {
    hips: [f.tilt, 0, 0], spine: [0.02 + f.lean * 0.6, 0, 0], chest: [-0.03 + f.lean * 0.4, 0, 0],
    neck: [0.04 - (f.tilt + f.lean) * 0.55, 0, 0], head: [-0.03 - (f.tilt + f.lean) * 0.45, 0, 0],
    hipL: [-f.F - f.tilt, 0, 0.02], kneeL: [f.F + f.S, 0, 0], ankleL: [-f.S, 0, 0],
    hipR: [-f.tilt, 0, -0.02], kneeR: [0, 0, 0], ankleR: [0, 0, 0],
    handL: [0.45, 0.4, 0.3], handR: [0.45, 0.4, 0.3],
    ...HAND0,
  };
  return { p, d };
}

// back foot target: ankle position (group space) and foot pitch phi (world, + = toes down)
function backFoot(t) {
  const land = toeToAnkle(Z_TOE, PHI_L);
  const rest = { y: ANK_R0.y, z: ANK_R0.z, phi: 0 };
  if (t < T_LIFT || t >= T_SWING) return { ...rest, contact: 'flat' };
  if (t < T_LAND) { // reach back: heel peels, foot travels back in a low arc, lands on the ball
    const k = prog(t, T_LIFT, T_LAND), e = sm(k);
    const phi = lerp(0, PHI_L, sm(clamp(k * 1.4)));
    const a = { z: lerp(rest.z, land.z, e), y: lerp(rest.y, land.y, e) + 0.05 * Math.sin(Math.PI * Math.pow(k, 0.8)) };
    a.y = smax(a.y, footAt(phi).h + 0.012); return { ...a, phi, contact: 'air' };
  }
  if (t < T_PUSH) { // toe pinned on the floor at Z_TOE; heel rises as we drop
    let k;
    if (t < T_BOT) k = sm5(prog(t, T_LAND, T_BOT)); else if (t < T_HOLD) k = 1; else k = 1 - sm5(prog(t, T_HOLD, T_PUSH));
    const phi = lerp(PHI_L, PHI_B, k);
    return { ...toeToAnkle(Z_TOE, phi), phi, contact: 'toe' };
  }
  { // swing forward to the start position
    const k = prog(t, T_PUSH, T_SWING), e = sm(k);
    const phi = lerp(PHI_L, 0, sm(clamp((k - 0.25) / 0.75)));
    const a = { z: lerp(land.z, rest.z, e), y: lerp(land.y, rest.y, e) + 0.05 * Math.sin(Math.PI * Math.pow(k, 1.1)) };
    a.y = smax(a.y, footAt(phi).h + 0.012); return { ...a, phi, contact: 'air' };
  }
}
// ankle position so the shoe tip touches (0, zToe) with foot pitch phi (table measured on the real shoe surface)
let FT = null; // [{h, dz}] for phi = i * 0.05
function footAt(phi) {
  const u = clamp(phi / 0.05, 0, FT.length - 1.001), i = Math.floor(u), k = u - i;
  return { h: lerp(FT[i].h, FT[i + 1].h, k), dz: lerp(FT[i].dz, FT[i + 1].dz, k) };
}
function toeToAnkle(zToe, phi) { const f = footAt(phi); return { y: f.h, z: zToe - f.dz }; }
const smax = (a, b, w = 0.02) => { const d = a - b; return b + (d + Math.sqrt(d * d + w * w)) / 2; };
let _ball0y = 0; const BALL0Y = () => _ball0y;

function ikBack(p, hip, ty, tz, phi) {
  const dy = ty - hip.y, dz = tz - hip.z;
  let L = Math.hypot(dy, dz); const Lmax = (LTH + LSH) * 0.99995; L = Math.min(L, Lmax);
  const dir = Math.atan2(-dz, -dy); // hip->ankle angle from straight down (world rotation about x, + = backwards)
  const K = Math.PI - Math.acos(clamp((LTH * LTH + LSH * LSH - L * L) / (2 * LTH * LSH), -1, 1)); // knee flexion
  const thigh = dir - Math.acos(clamp((LTH * LTH + L * L - LSH * LSH) / (2 * LTH * L), -1, 1));   // knee points forward
  const tilt = p.hips[0];
  p.hipR = [thigh - tilt, 0, -0.02]; p.kneeR = [K, 0, 0]; p.ankleR = [phi - (thigh + K), 0, 0];
  return { L, K };
}

function solve(t) {
  const { p, d } = buildPose(t);
  // 1) pin the front (left) ankle
  p.root = { x: 0, y: 0, z: 0 };
  rig.setPose(p);
  const a = B.ankleL.getWorldPosition(V()); rig.group.worldToLocal(a);
  p.root = { x: ANK_L0.x - a.x, y: ANK_L0.y - a.y, z: ANK_L0.z - a.z };
  rig.setPose(p);
  // 2) back leg IK in the sagittal plane (hip -> ankle target), then 3 correction passes on the real shoe surface:
  //    lowest point of the shoe -> wanted height (0 when the toe is planted), front-most point -> wanted z (no sliding)
  const hip = B.hipR.getWorldPosition(V()); rig.group.worldToLocal(hip);
  const bf = backFoot(t), ft = footAt(bf.phi);
  const wantY = bf.y - ft.h, wantZ = bf.z + ft.dz;
  let ty = bf.y, tz = bf.z, info;
  for (let it = 0; it < 4; it++) {
    info = ikBack(p, hip, ty, tz, bf.phi);
    if (it === 3) break;
    const m = rig.measure(p);
    ty -= m.y.ankleR - wantY; tz -= m.zMax.ankleR - wantZ;
  }
  rig.setPose(p);
  bf.lowY = wantY;
  if (Q.get('dbg')) console.warn('[dbg]', t.toFixed(2), 'hip', hip.y.toFixed(3), hip.z.toFixed(3), 'bf', ty.toFixed(3), tz.toFixed(3), bf.phi.toFixed(2), 'L', info.L.toFixed(3), 'K', info.K.toFixed(2));
  return { p, d, bf };
}

function bg(W, H) {
  const c = document.createElement('canvas'); c.width = W / 2; c.height = H / 2; const g = c.getContext('2d');
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, c.width, c.height);
  const rg = g.createRadialGradient(c.width * 0.5, c.height * 0.42, 0, c.width * 0.5, c.height * 0.42, c.width * 0.75);
  rg.addColorStop(0, 'rgba(46,110,230,0.42)'); rg.addColorStop(0.45, 'rgba(30,80,190,0.16)'); rg.addColorStop(1, 'rgba(11,26,58,0)');
  g.fillStyle = rg; g.fillRect(0, 0, c.width, c.height);
  // faint floor band (lower third of the 4:5 crop)
  const fl = g.createLinearGradient(0, c.height * 0.66, 0, c.height * 0.85);
  fl.addColorStop(0, 'rgba(5,12,32,0)'); fl.addColorStop(1, 'rgba(5,12,32,0.35)');
  g.fillStyle = fl; g.fillRect(0, c.height * 0.66, c.width, c.height * 0.34);
  // light grain (deterministic)
  const id = g.getImageData(0, 0, c.width, c.height); let s = 12345;
  for (let i = 0; i < id.data.length; i += 4) { s = (s * 1664525 + 1013904223) >>> 0; const n = ((s >>> 24) - 128) * 0.035; id.data[i] += n; id.data[i + 1] += n; id.data[i + 2] += n; }
  g.putImageData(id, 0, 0);
  const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; return tx;
}

// hands on hips: palm onto a point on the hip crest (hips frame), solved once standing; per frame re-solved from it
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
  for (let it = 0; it < 90 && step > 0.002; it++) {
    let imp = false;
    for (let i = 0; i < 4; i++) for (const dd of [step, -step]) { const y = x.slice(); y[i] += dd; const c = cost(y); if (c < c0) { c0 = c; x = y; imp = true; } }
    if (!imp) step *= 0.5;
  }
  return { pose: build(x), v: x, err: Math.sqrt(c0) };
}

function frame(lt) {
  const t = ((lt % LOOP) + LOOP) % LOOP, tr = t % REP;
  const { p } = solve(tr);
  rig.setPose(p);
  kit.update();
  // contact shadow under the back foot's ball (the far foot reads as hovering without one)
  { const bf = backFoot(tr), ft = footAt(bf.phi), lowY = bf.y - ft.h;
    const a = rig.group.localToWorld(rig.group.worldToLocal(B.ankleR.getWorldPosition(V())));
    const toeZ = bf.contact === 'toe' ? Z_TOE : a.z + ft.dz * 0.7;
    TOE.position.set(a.x, MT + 0.002, toeZ - 0.02);
    TOE.material.opacity = clamp(1 - lowY / 0.07);
    TOE2.position.set(ANK_L0.x, MT + 0.002, ANK_L0.z + 0.05); }
  const yaw = Q.get('yaw') != null ? parseFloat(Q.get('yaw')) : SX * (Math.PI / 2 - 0.55);
  const dist = parseFloat(Q.get('d') || '6.7'), ty = parseFloat(Q.get('ty') || '0.8'), cy = parseFloat(Q.get('cy') || '0.72'), tz = -0.3;
  cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
  r.render(scene, cam);
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = bg(ctx.W, ctx.H);
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig; B = rig.bones;
    { // soft contact blobs (radial, dark navy) for the back toe and the front foot
      const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
      const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64); rg.addColorStop(0, 'rgba(2,6,18,0.9)'); rg.addColorStop(0.5, 'rgba(2,6,18,0.35)'); rg.addColorStop(1, 'rgba(2,6,18,0)');
      g.fillStyle = rg; g.fillRect(0, 0, 128, 128); const tx = new THREE.CanvasTexture(c);
      const mk = (sx, sz) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.scale.set(sx, sz, 1); m.renderOrder = -1; scene.add(m); return m; };
      TOE = mk(0.24, 0.2); TOE2 = mk(0.22, 0.36); TOE2.material.opacity = 0.6;
    }
    // same studio mat as the floor moves: the far (back) foot needs a floor to read as planted
    { const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.72, l: 1.4, color: '#2B3A63' }); mat.position.z = -0.32; scene.add(mat); MT = mat.userData.top; rig.group.position.y = MT; }
    // rest measurements
    rig.setPose({});
    const g = (j) => rig.group.worldToLocal(B[j].getWorldPosition(V()));
    ANK_L0 = g('ankleL'); ANK_R0 = g('ankleR'); HIP_R0 = g('hipR');
    LTH = g('kneeR').distanceTo(HIP_R0); LSH = g('kneeR').distanceTo(ANK_R0);
    SX = Math.sign(ANK_L0.x) || 1;
    // ball of the foot in ankle-local (rest-aligned) coordinates
    BALL = new THREE.Vector3(0, -0.095, 0.12); _ball0y = 0;
    { const w = B.ankleR.localToWorld(BALL.clone()); rig.group.worldToLocal(w); _ball0y = w.y - ANK_R0.y; BALL = new THREE.Vector3(0, w.y - ANK_R0.y, w.z - ANK_R0.z); }
    // toeToAnkle uses: ankle.y = -(rotated ball).y  (ball on y = 0); keep formula simple
    FT = [];
    for (let i = 0; i <= 34; i++) { const m = rig.measure({ ankleR: [i * 0.05, 0, 0] }); FT.push({ h: ANK_R0.y - m.y.ankleR, dz: m.zMax.ankleR - ANK_R0.z }); }
    console.warn('[lunge] foot table', FT.filter((_, i) => i % 6 === 0).map((f) => f.h.toFixed(3) + '/' + f.dz.toFixed(3)).join(' '));
    // step length: bottom pose, back thigh E_B behind vertical, toe on the floor
    {
      const { p } = buildPose(T_BOT); p.root = {}; rig.setPose(p);
      const a = rig.group.worldToLocal(B.ankleL.getWorldPosition(V()));
      p.root = { x: ANK_L0.x - a.x, y: ANK_L0.y - a.y, z: ANK_L0.z - a.z }; rig.setPose(p);
      const hip = rig.group.worldToLocal(B.hipR.getWorldPosition(V()));
      const kn = { y: hip.y - LTH * Math.cos(E_B), z: hip.z - LTH * Math.sin(E_B) };
      const fb = footAt(PHI_B), ay = fb.h;
      const az = kn.z - Math.sqrt(Math.max(0, LSH * LSH - (ay - kn.y) ** 2));
      Z_TOE = az + fb.dz;
      console.warn('[lunge] bottom hip', hip.y.toFixed(3), hip.z.toFixed(3), 'Z_TOE', Z_TOE.toFixed(3), 'ankY', ay.toFixed(3));
      // touch-down depth: first depth where the back leg reaches the toe spot with ~4% knee slack
      const tgt = toeToAnkle(Z_TOE, PHI_L);
      for (let d = 0.2; d <= 1; d += 0.01) {
        const q = buildPose(0).p; const f = frontAt(d);
        Object.assign(q, { hips: [f.tilt, 0, 0], hipL: [-f.F - f.tilt, 0, 0.02], kneeL: [f.F + f.S, 0, 0], ankleL: [-f.S, 0, 0], root: {} });
        rig.setPose(q); const a2 = rig.group.worldToLocal(B.ankleL.getWorldPosition(V()));
        q.root = { x: ANK_L0.x - a2.x, y: ANK_L0.y - a2.y, z: ANK_L0.z - a2.z }; rig.setPose(q);
        const h = rig.group.worldToLocal(B.hipR.getWorldPosition(V()));
        if (Math.hypot(tgt.y - h.y, tgt.z - h.z) <= (LTH + LSH) * 0.965) { DL = d; break; }
      }
      setContactTimes();
      console.warn('[lunge] DL', DL.toFixed(2), 'T_LAND', T_LAND.toFixed(2), 'T_PUSH', T_PUSH.toFixed(2));
      rig.setPose({});
    }
    // hands on hips
    HAND0 = {};
    const stand = buildPose(0).p;
    const hl = reachHand(stand, 'L', [0.17, 0.03, 0.0], [0.3, -0.6, 0.55, -1.7]);
    const hr = reachHand(hl.pose, 'R', [0.17, 0.03, 0.0], [0.3, -0.6, 0.55, -1.7]);
    HAND0 = { shoulderL: hr.pose.shoulderL, elbowL: hr.pose.elbowL, shoulderR: hr.pose.shoulderR, elbowR: hr.pose.elbowR, wristL: [0.1, 0, -0.25], wristR: [0.1, 0, 0.25] };
    console.warn('[lunge] LTH', LTH.toFixed(3), 'LSH', LSH.toFixed(3), 'SX', SX, 'ball', BALL.toArray().map((x) => x.toFixed(3)).join(','), 'handErr', hl.err.toFixed(3), hr.err.toFixed(3), JSON.stringify(HAND0));
    if (Q.get('chk')) { // contact check: lowest surface point of feet / back knee per frame (floor = 0)
      const rows = [];
      for (let i = 0; i <= 90; i += 3) { const { p } = solve(i / 30); const m = rig.measure(p); rows.push(`${(i / 30).toFixed(2)} L${m.y.ankleL.toFixed(3)} R${m.y.ankleR.toFixed(3)} kR${m.y.kneeR.toFixed(3)} zR${m.zMax.ankleR.toFixed(3)} zL${m.zMax.ankleL.toFixed(3)} min${m.minY.toFixed(3)}`); }
      console.warn('[chk]', rows.join(' | '));
    }
    rig.setPose({});
    kit.prewarm(r, cam);
  },
  frame,
};
