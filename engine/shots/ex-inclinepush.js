// App exercise loop: INCLINE PUSH-UP, hands on a chair seat ("inclinepush"). 2 reps x 2.4 s = 4.8 s seamless loop.
// Reference (app/ex-ref/inclinepush/REF.md): NASM side view (angles) + NASM 3/4 (timing). Seat ~46 cm, hands on the front
// edge (heel of the hand ~4 cm in), a bit wider than the shoulders; body one rigid plank pivoting on the balls of the feet.
// Body line (ankle-hip-shoulder) ~34 deg at the top, ~27 deg at the bottom with the chest ~4.5 cm from the seat edge;
// elbows back ~45 deg, forearms ~vertical at the bottom. Tempo per rep: 1.2 s down, 0.2 s pause, 0.8 s up, 0.2 s top.
// Pose: plank via root.rx (hips / knees / spine straight, ankles plantar-flexed, heels up). Feet: the lowest SHOE vertex
// (exact rigid shoe geometry, not the sparse measure() samples) is put on the mat at a fixed z every frame -> no sinking,
// no sliding (it only rolls over the toe cap). Arms: 2-bone IK onto fixed palm targets on the seat (palms flat).
// Chest clearance is measured on the skinned body / pants vertices (SkinnedMesh.getVertexPosition), not on bone points.
//   node render.mjs --scene ex-inclinepush --stills 0,0.6,1.2,1.9 --out out/ex-inclinepush/s1
// Debug query: &t=<s> freeze · &p=<0..1> depth · &yaw= &d= &cy= &ty= &tz= camera · &side=1 low side close-up · &rep=1 logs
import { renderer3, clamp, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createMat, toonify } from '../rig/props.js';

let THREE, r, scene, cam, rig, kit, Q, matTop = 0;
let QARM = null, UA = 0.29, FA = 0.255, TOP = 0, BOT = 0, HAND = null, FOOT_Z = 0, SHOES = null, SH = {};
const D2R = Math.PI / 180;
const REP = 2.4, LOOP = 4.8;
const SEAT = 0.46, SOFA_W = 1.5, SOFA_D = 1.14;   // v5: deeper seat so the head clears the backrest at the bottom   // sofa seat top (group-local: the sofa stands on the mat level like Rig)
const EDGE = 0.42;                                // z of the seat cushion's front edge (the sofa faces Rig, i.e. -z)
const TOP_DEG = 34, CHEST_GAP = 0.045;            // body line at the top; chest-to-edge gap at the bottom
const SHOE_LIFT = 0.003;                          // the shoe's lowest vertex sits this far above the mat (outline / AA)
const WRIST_Y = 0.017;                            // wrist joint above the seat when the palm is flat
const HIN = 0.06, HOUT = 0.06;                    // heel of the hand in from the edge; hands this much wider than the shoulders

const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k));
// depth 0 = top (arms long), 1 = bottom (chest at the edge)
function depth(t) {
  const u = ((t % REP) + REP) % REP;
  if (u < 1.2) return sine(u / 1.2);
  if (u < 1.4) return 1;
  if (u < 2.2) return 1 - sine((u - 1.4) / 0.8);
  return 0;
}
const qn = (k, d) => (Q && Q.get(k) != null ? parseFloat(Q.get(k)) : d);

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const wp = (b) => rig.bones[b].getWorldPosition(V());
const toGroup = (v) => rig.group.worldToLocal(v.clone());

// rigid plank at body angle th (rad above the floor), depth p
function basePose(th, p) {
  const pf = lerp(qn('pft', -8), qn('pfb', -14), p) * D2R;
  return {
    root: { rx: Math.PI / 2 - th },
    hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0],
    neck: [lerp(qn('nt', -0.12), qn('nb', -0.16), p), 0, 0], head: [lerp(qn('ht', -0.06), qn('hb', -0.1), p), 0, 0], // neutral: gaze at the seat
    hipL: [0, 0, 0.03], hipR: [0, 0, -0.03],
    kneeL: [0.02, 0, 0], kneeR: [0.02, 0, 0],
    ankleL: [pf, 0, -0.03], ankleR: [pf, 0, 0.03],
    handL: [0.04, 0.03, 0.1], handR: [0.04, 0.03, 0.1],
  };
}

// exact rigid shoe meshes (children of the ankle bones with the shoe material)
function shoeMeshes() {
  const out = [];
  for (const S of ['L', 'R']) for (const c of rig.bones['ankle' + S].children) if (c.isMesh && c.material === rig.materials.shoe) out.push(c);
  return out;
}
// lowest shoe point in group space
function shoeLow() {
  let best = null; const v = V();
  for (const m of SHOES) {
    const p = m.geometry.attributes.position, M = m.matrixWorld;
    for (let i = 0; i < p.count; i += 2) {
      v.fromBufferAttribute(p, i).applyMatrix4(M); const g = toGroup(v);
      if (!best || g.y < best.y) best = g;
    }
  }
  return best;
}

// sets the plank so the lowest shoe point is on the mat at z = FOOT_Z
function placePose(th, p) {
  const pose = basePose(th, p);
  pose.root.y = 0; pose.root.z = 0;
  rig.setPose(pose);
  const lo = shoeLow();
  pose.root.y = SHOE_LIFT - lo.y; pose.root.z = FOOT_Z - lo.z;
  rig.setPose(pose);
  return pose;
}

// skinned surface points (body + pants), group space; step = vertex stride
// (noArms: skip vertices whose dominant bone is a shoulder / elbow / wrist)
let ARMB = null;
function surface(step, fn, noArms) {
  const v = V();
  if (!ARMB) ARMB = new Set(rig.skeleton.bones.map((b, i) => (/shoulder|elbow|wrist/.test(b.name) ? i : -1)).filter((i) => i >= 0));
  for (const m of [rig.meshes.body, rig.meshes.pants]) {
    const n = m.geometry.attributes.position.count, SI = m.geometry.attributes.skinIndex, SW = m.geometry.attributes.skinWeight;
    for (let i = 0; i < n; i += step) {
      if (noArms) { let b = 0, w = -1; for (let k = 0; k < 4; k++) { const wk = SW.getComponent(i, k); if (wk > w) { w = wk; b = SI.getComponent(i, k); } } if (ARMB.has(b)) continue; }
      m.getVertexPosition(i, v); v.applyMatrix4(m.matrixWorld); fn(toGroup(v));
    }
  }
}
// gap between the trunk/head and the seat's front top edge (the line y = SEAT, z = EDGE); negative = inside the seat
function chestGap() {
  let g = 1e9;
  surface(3, (q) => {
    if (q.z > EDGE && q.y < SEAT) { g = Math.min(g, -1); return; } // inside the seat volume
    g = Math.min(g, Math.hypot(q.y - SEAT, q.z - EDGE));
  }, true);
  return g;
}

function quatFromAxes(x, y, z) { return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
function setWorldQuat(bone, qw) {
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(qw));
  bone.updateMatrixWorld(true);
}
// 2-bone IK: shoulder -> elbow -> wrist onto T (world), elbow toward pole; palm flat, fingers forward (same as ex-knees)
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
// elbows back along the body and out (~45 deg), lifted away from the seat
const POLE = (sx, p) => V(sx * qn('px', 0.9), lerp(qn('pyt', 0.2), qn('pyb', 0.45), p), -1).normalize();
function armsFor(p) { const o = {}; for (const [S, sx] of [['L', 1], ['R', -1]]) o[S] = solveArm(S, HAND[S], POLE(sx, p), sx); return o; }

// rounded box (same idea as props.js): box corners pushed onto spheres of radius r
function roundedBox(w, h, d, r = 0.01, seg = 4) {
  const g = new THREE.BoxGeometry(w, h, d, seg * 2, seg * 2, seg * 2);
  const p = g.attributes.position, hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r, v = V(), c = V();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    c.set(Math.max(-hw, Math.min(hw, v.x)), Math.max(-hh, Math.min(hh, v.y)), Math.max(-hd, Math.min(hd, v.z)));
    v.sub(c); if (v.lengthSq() > 0) v.setLength(r); v.add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
// simple 2-seat sofa in the Rig toon look. Local: floor y = 0, x centred, the FRONT edge of the seat cushion on z = 0,
// the sofa extends toward +z. Deep seat (backrest 0.72 m behind the edge) so the head never goes behind the backrest
// from the 3/4 camera; no armrests, they would hide the near arm.
function createSofa(o) {
  const grp = new THREE.Group(); grp.name = 'sofa';
  const cFrame = '#2F3B5C', cCush = '#4C5F8C', cLeg = '#1B2338';
  const add = (geo, color, pos, rot) => { const m = new THREE.Mesh(geo, null); toonify(THREE, m, { ...o, color }); m.position.set(...pos); if (rot) m.rotation.set(...rot); grp.add(m); return m; };
  const W = SOFA_W, D = SOFA_D, inner = W - 0.04, cushD = 0.9;   // armless (an armrest would hide the near arm)
  add(roundedBox(W - 0.04, 0.26, D - 0.06, 0.03), cFrame, [0, 0.07 + 0.13, D / 2 - 0.02]);                  // base
  add(roundedBox(inner - 0.01, 0.14, cushD, 0.028), cCush, [0, SEAT - 0.07, cushD / 2]);                    // seat cushion, top = SEAT
  add(roundedBox(inner - 0.01, 0.46, 0.2, 0.06), cCush, [0, SEAT + 0.16, cushD + 0.1], [-0.12, 0, 0]);       // back cushion
  add(roundedBox(W, 0.52, 0.16, 0.04), cFrame, [0, 0.07 + 0.52 / 2 + 0.18, D - 0.08]);                      // back frame
  for (const sx of [-1, 1]) for (const z of [0.08, D - 0.08]) add(roundedBox(0.05, 0.08, 0.05, 0.012, 2), cLeg, [sx * (W / 2 - 0.08), 0.04, z]);
  return grp;
}

function blobTex(a0 = 0.95, a1 = 0.6) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, `rgba(2,6,20,${a0})`); gr.addColorStop(0.55, `rgba(2,6,20,${a1})`); gr.addColorStop(1, 'rgba(3,8,24,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}
function blob(tex, opacity = 1) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); return m;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene();
    // app background: navy + one soft blue radial glow (same as the other move loops)
    const cv = document.createElement('canvas'); cv.width = 540; cv.height = 960;
    const g = cv.getContext('2d'); g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, 540, 960);
    const gr = g.createRadialGradient(270, 440, 0, 270, 440, 420);
    gr.addColorStop(0, 'rgba(46,96,190,0.42)'); gr.addColorStop(0.5, 'rgba(30,70,160,0.16)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 540, 960);
    const bg = new THREE.CanvasTexture(cv); bg.colorSpace = THREE.SRGBColorSpace; scene.background = bg;
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    // camera on +x / +z (Rig's left side, toward the head): key light from the camera side, lime rim behind
    kit.key.position.set(3.0, 3.1, 2.4); kit.rim.position.set(-3.0, 1.5, -2.0);
    rig.uniforms.uKey.value.copy(kit.key.position).normalize();
    rig.uniforms.uRimDir.value.copy(kit.rim.position).normalize();
    const mat = createMat(THREE, { uniforms: rig.uniforms, w: 0.86, l: 2.25, color: '#2B3A63' });
    matTop = mat.userData.top; rig.group.position.y = matTop;
    rig.group.updateMatrixWorld(true);
    // sofa: seat cushion front edge at z = EDGE, facing Rig; same base level as Rig (mat top)
    // own key light for the sofa (view space, toward the camera): the side panels stay in the lit navy tones instead of the
    // flat-black deep shade they got from Rig's key at this angle
    const sofa = createSofa({ uniforms: { uKey: { value: new THREE.Vector3(0.55, 0.6, 1).normalize() }, uRimDir: rig.uniforms.uRimDir, uRes: rig.uniforms.uRes } }); sofa.position.set(0, matTop, EDGE); scene.add(sofa);
    SHOES = shoeMeshes();
    const ab = 35 * D2R; QARM = { L: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), ab), R: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ab) };
    UA = rig.bones.elbowL.position.length(); FA = rig.bones.wristL.position.length();
    // top: body angle + feet position such that the arms are long (elbow ~4 deg) and lean ARM_TILT forward of vertical
    // (NASM side view: hands just ahead of the shoulders). Nested bisection: feet z for the reach, body angle for the tilt.
    const need = (UA + FA) * 0.9993, TILT = qn('tilt', 2) * D2R;
    let HX = 0.2;
    const reachAt = (th, fz) => {
      FOOT_Z = fz; placePose(th, 0);
      const sL = toGroup(wp('shoulderL')), sR = toGroup(wp('shoulderR'));
      HX = Math.abs(sL.x - sR.x) / 2 + HOUT;
      return { d: Math.hypot(sL.y - (SEAT + WRIST_Y), sL.x - HX, sL.z - (EDGE + HIN)), tilt: Math.atan2(EDGE + HIN - sL.z, sL.y - SEAT - WRIST_Y) };
    };
    const feetFor = (th) => { reachAt(th, 0); let lo = -2.5, hi = EDGE + HIN - toGroup(wp('shoulderL')).z; for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (reachAt(th, mid).d < need) hi = mid; else lo = mid; } return (lo + hi) / 2; };
    let lo, hi;
    if (qn('top', 0)) TOP = qn('top', 0) * D2R;
    else {
      lo = 25 * D2R; hi = 55 * D2R;   // steeper body -> shoulders higher & closer -> arms more vertical (less tilt)
      for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; const fz = feetFor(mid), R = reachAt(mid, fz); if (R.d > need * 1.002 || R.tilt < TILT) hi = mid; else lo = mid; }
      TOP = (lo + hi) / 2;
    }
    FOOT_Z = feetFor(TOP); reachAt(TOP, FOOT_Z);
    HAND = { L: rig.group.localToWorld(V(HX, SEAT + WRIST_Y, EDGE + HIN)), R: rig.group.localToWorld(V(-HX, SEAT + WRIST_Y, EDGE + HIN)) };
    // bottom: body angle where the chest is CHEST_GAP from the seat's front edge
    const gapAt = (th) => { placePose(th, 1); return chestGap(); };
    lo = 5 * D2R; hi = TOP;
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (gapAt(mid) < CHEST_GAP) lo = mid; else hi = mid; }
    BOT = qn('bot', 0) ? qn('bot', 0) * D2R : (lo + hi) / 2;
    console.warn('[incline] top', (TOP / D2R).toFixed(1), 'bot', (BOT / D2R).toFixed(1), 'gap', gapAt(BOT).toFixed(3), 'footZ', FOOT_Z.toFixed(3), 'HX', HX.toFixed(3), 'UA', UA.toFixed(3), 'FA', FA.toFixed(3));
    // mat centred between the feet and the chair's back legs
    const zA = FOOT_Z - 0.3, zB = EDGE - 0.02; mat.scale.z = (zB - zA) / 2.25; mat.position.z = (zA + zB) / 2;
    scene.add(mat);
    // contact shadows: shoes on the mat, palms on the seat, the chair on the mat
    const tex = blobTex();
    SH.feet = ['L', 'R'].map(() => blob(tex));
    SH.palms = ['L', 'R'].map(() => blob(tex, 0.55));
    SH.chair = blob(blobTex(0.7, 0.45), 0.85);
    SH.chair.position.set(0, matTop + 0.001, EDGE + SOFA_D / 2); SH.chair.scale.set(SOFA_W + 0.35, SOFA_D + 0.35, 1);
    cam.position.set(3, 0.6, 3); cam.lookAt(0, 0.3, 0);
    kit.prewarm(r, cam);
  },
  frame(lt) {
    const t = Q.get('t') != null ? parseFloat(Q.get('t')) : lt;
    const tl = ((t % LOOP) + LOOP) % LOOP;
    const p = Q.get('p') != null ? parseFloat(Q.get('p')) : depth(tl);
    const th = lerp(TOP, BOT, p);
    placePose(th, p);
    const arms = armsFor(p);
    kit.update();
    rig.group.updateMatrixWorld(true);
    // shoe shadows: centred a little behind the toe contact, under the raised foot
    const lo = shoeLow();
    for (const [i, S] of [[0, 'L'], [1, 'R']].map((a) => a)) {
      const A = toGroup(wp('ankle' + S));
      const sh = SH.feet[i];
      sh.position.set(A.x, matTop + 0.002, lerp(lo.z, A.z, 0.35));
      sh.scale.set(0.16, 0.26, 1);
    }
    for (const [i, S] of [[0, 'L'], [1, 'R']]) {
      const W = toGroup(wp('wrist' + S));
      SH.palms[i].position.set(W.x, matTop + SEAT + 0.002, W.z + 0.06); SH.palms[i].scale.set(0.15, 0.2, 1);
    }
    if (Q.get('rep')) {
      const g = (b) => toGroup(wp(b));
      const S = g('shoulderL'), E = toGroup(arms.L.E), Wr = g('wristL'), H = g('hipL'), A = g('ankleL'), N = g('neck'), Hp = g('hips');
      const line = Math.atan2(S.y - A.y, S.z - A.z) / D2R;
      const elbow = 180 - S.clone().sub(E).angleTo(Wr.clone().sub(E)) / D2R;
      const flex = E.clone().sub(S).angleTo(Hp.clone().sub(N)) / D2R;
      const fore = Math.atan2(Math.hypot(E.z - Wr.z, E.x - Wr.x), E.y - Wr.y) / D2R;
      const trunkAx = N.clone().sub(Hp).normalize(), ua = E.clone().sub(S);
      const flare = Math.atan2(Math.abs(ua.x), -ua.dot(trunkAx)) / D2R;
      let minY = 1e9; surface(6, (q) => { if (q.z < EDGE - 0.05) minY = Math.min(minY, q.y); });
      console.warn('[rep]', t.toFixed(2), 'p', p.toFixed(2), 'line', line.toFixed(1), 'elbow', elbow.toFixed(0), 'shFlex', flex.toFixed(0), 'flare', flare.toFixed(0), 'forearmFromVert', fore.toFixed(0),
        'shoeLow', lo.y.toFixed(4), lo.z.toFixed(3), 'bodyMinY(behind edge)', minY.toFixed(3), 'gap', chestGap().toFixed(3), 'hip', H.y.toFixed(2), 'sh-hand dz', (S.z - EDGE - HIN).toFixed(3), 'shY', S.y.toFixed(3), 'E', E.toArray().map((x) => x.toFixed(2)).join(','));
    }
    const yaw = qn('yaw', 64 * D2R), dist = qn('d', 7.3);
    const ty = qn('ty', 0.45), cy = qn('cy', 1.65), tz = qn('tz', 0.22);
    cam.position.set(Math.sin(yaw) * dist, cy, Math.cos(yaw) * dist + tz); cam.lookAt(0, ty, tz);
    if (Q.get('side')) { cam.position.set(6.5, 0.6, 0.0); cam.lookAt(0, 0.6, 0.0); }
    r.render(scene, cam);
  },
};
