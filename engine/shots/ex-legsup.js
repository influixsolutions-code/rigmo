// App exercise loop: legs-up-the-wall hold (app id "legsup"). One slow breath per loop, LOOP seconds, seamless.
//   node render.mjs --stills 0,1.25,2.5,3.75 --query shot=ex-legsup --out out/ex-legsup/r1
//   node render.mjs --from 0 --to 5 --query shot=ex-legsup --out out/ex-legsup/loop.mp4   (1080x1920; crop the centre 1080x1350)
// Reference (Yoga With Adriene / Yogaia / Runner's World): side view, wall at the right edge, lying flat, hips ~90 deg,
// legs straight-soft and resting on the wall, sit bones close to the wall, arms out ~40 deg palms up, belly breathing.
// Debug: &yaw=.. &d=.. &ty=.. &tz=.. &cy=..  &p=<json partial pose override>
import { renderer3, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createWall, createMat } from '../rig/props.js';

export const LOOP = 5.0;
let THREE, r, scene, cam, rig, kit, Q, mat, BASE, ROOT0, floorY;

// breath curve: 0 at t=0 (end of exhale), 1 at top of inhale (t = 2.2 s), back to 0 at LOOP. Inhale shorter than exhale,
// both ease-in-out (cosine), with a short natural pause (flat) at the bottom of the exhale.
function breath(t) {
  const u = ((t % LOOP) + LOOP) % LOOP;
  const TIN = 2.1, TOUT = 4.7; // inhale 0..2.1, exhale 2.1..4.7, rest 4.7..5.0
  if (u < TIN) return 0.5 - 0.5 * Math.cos(Math.PI * u / TIN);
  if (u < TOUT) return 0.5 + 0.5 * Math.cos(Math.PI * (u - TIN) / (TOUT - TIN));
  return 0;
}
// heels reach toward the ceiling during the second half of the exhale, released on the inhale (0..1, 0 at the loop point)
function reach(t) {
  const u = ((t % LOOP) + LOOP) % LOOP;
  if (u < 2.6) return 0;
  if (u < 3.9) return 0.5 - 0.5 * Math.cos(Math.PI * (u - 2.6) / 1.3);
  if (u < 4.6) return 1 - (0.5 - 0.5 * Math.cos(Math.PI * (u - 3.9) / 0.7));
  return 0;
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mirror = (v) => [v[0], -v[1], -v[2]];

function poseAt(t) {
  const b = breath(t), h = reach(t);
  const p = { ...BASE };
  p.ankleL = add(BASE.ankleL, [-0.2 * h, 0, 0]);       // heels reach up (slight dorsiflexion)
  p.ankleR = add(BASE.ankleR, [-0.2 * h, 0, 0]);
  p.handL = [BASE.handL[0] + 0.08 * (1 - b), BASE.handL[1], BASE.handL[2]];
  p.handR = [BASE.handR[0] + 0.08 * (1 - b), BASE.handR[1], BASE.handR[2]];
  p.root = { ...ROOT0 };
  return p;
}

// belly breathing: the abdomen (spine bone) expands front-back, the chest is counter-scaled so the ribs / arms / head
// stay put. (rig's own pose.belly scales the hips bone, which with 90 deg hip flexion would also stretch the legs.)
function applyBreath(t) {
  const s = 1 + 0.2 * breath(t);
  rig.bones.spine.scale.set(1, 1, s); rig.bones.chest.scale.set(1, 1, 1 / s);
  rig.group.updateMatrixWorld(true);
}

function glowTexture() {
  const cv = document.createElement('canvas'); cv.width = 540; cv.height = 960;
  const g = cv.getContext('2d');
  g.fillStyle = '#0B1A3A'; g.fillRect(0, 0, 540, 960);
  const gr = g.createRadialGradient(270, 430, 0, 270, 430, 420);
  gr.addColorStop(0, 'rgba(46,104,214,0.42)'); gr.addColorStop(0.5, 'rgba(30,70,160,0.16)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 540, 960);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
// floor: a soft lighter-navy pool that fades out at the edges (no hard horizon line)
function floorPlane() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(36,62,120,0.95)'); gr.addColorStop(0.6, 'rgba(26,48,98,0.6)'); gr.addColorStop(1, 'rgba(11,26,58,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = -2; return m;
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = glowTexture();
    cam = new THREE.PerspectiveCamera(26, ctx.W / ctx.H, 0.1, 60);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    const o = { uniforms: rig.uniforms };
    const wall = createWall(THREE, { ...o, w: 9, h: 4.5, color: '#16295A', base: '#16295A' }); // wide + tall: no box corners in frame, close to the app navy
    wall.rotation.y = Math.PI; wall.position.z = rig.UPWALL_Z; scene.add(wall);
    mat = createMat(THREE, { ...o, color: '#2B3A63', l: 1.85, w: 1.5, t: 0.008 });
    mat.position.z = rig.UPWALL_Z - 1.85 / 2 - 0.12; scene.add(mat);
    floorY = mat.userData.top;
    const fl = floorPlane(); fl.scale.set(4.2, 3.2, 1); fl.position.set(0, -0.002, -0.4); scene.add(fl);

    // ---- base hold pose: start from rig's legsUpWall (legs vertical, heels/calves on the wall, back flat), then
    // arms out ~40 deg to the sides, palms up, resting on the floor; soft knees; neutral head with a slight chin tuck.
    const P = rig.POSES.legsUpWall;
    const arm = JSON.parse(Q.get('arm') || '[0.1,0,0.75]'), elb = JSON.parse(Q.get('elb') || '[0.1,0,0]');
    let base = {
      ...P,
      kneeL: [0.06, 0, 0], kneeR: [0.06, 0, 0],
      neck: [0.1, 0, 0], head: [0.04, 0, 0],
      shoulderL: arm, shoulderR: mirror(arm), elbowL: elb, elbowR: mirror(elb),
      wristL: [0, 1.2, 0], wristR: mirror([0, 1.2, 0]),
      handL: [0.22, 0.12, 0.25], handR: [0.22, 0.12, 0.25],
    };
    // shoulder extension solved so the backs of the arms / hands rest on the floor (same level as the shoulder blades)
    const withS = (sx) => ({ ...base, shoulderL: [sx, arm[1], arm[2]], shoulderR: mirror([sx, arm[1], arm[2]]) });
    const gapAt = (sx) => { const m = rig.measure(withS(sx)); return Math.min(m.y.wristL, m.y.elbowL) - Math.min(m.y.chest, m.y.spine) - 0.006; };
    if (Q.get('rep')) console.warn('[gap]', [-0.8, -0.5, -0.2, 0, 0.2, 0.5].map((x) => x + ':' + gapAt(x).toFixed(3)).join(' '));
    let lo = -0.8, hi = 0.6, flo = gapAt(lo);
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2, fm = gapAt(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
    base = withS((lo + hi) / 2);
    Object.assign(base, JSON.parse(Q.get('p') || '{}'));
    // re-ground: back on the floor (mat top), front-most point (heels / calves) on the wall
    base = rig.groundPose(base, { wallUp: rig.UPWALL_Z });
    BASE = base; ROOT0 = { ...base.root };
    rig.group.position.y = floorY;
    if (Q.get('rep')) {
      const rep = (m) => ['hips', 'chest', 'head', 'ankleL', 'kneeL', 'wristL', 'elbowL', 'wristR', 'elbowR'].map((j) => `${j}:y${m.y[j].toFixed(3)}/z${m.zMax[j].toFixed(3)}`).join(' ');
      console.warn('[rep] t0', rep(rig.measure(poseAt(0))));
      console.warn('[rep] t2.1', rep(rig.measure(poseAt(2.1))));
      console.warn('[rep] t3.9', rep(rig.measure(poseAt(3.9))));
      console.warn('[rep] root', JSON.stringify(ROOT0), 'wall', rig.UPWALL_Z);
    }
    kit.prewarm(r, cam);
  },
  frame(lt) {
    rig.setPose(poseAt(lt)); applyBreath(lt);
    if (Q.get('rep') === 'w') { const v = new THREE.Vector3(); console.warn('[w]', lt.toFixed(2), ['ankleL', 'kneeL', 'hips', 'chest', 'head', 'wristL', 'wristR'].map((j) => { rig.bones[j].getWorldPosition(v); return `${j}:${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`; }).join(' ')); }
    rig.setXray(0);
    kit.update();
    // side (sagittal) view from the lit side, a few degrees toward the head so the wall face reads; camera ~12 deg above
    // hip height; a very slow drift that returns exactly at the loop point.
    const ph = (2 * Math.PI * lt) / LOOP;
    const yaw = parseFloat(Q.get('yaw') || '-1.62') + 0.008 * Math.sin(ph);
    const d = parseFloat(Q.get('d') || '5.5'), ty = parseFloat(Q.get('ty') || '0.47'), tz = parseFloat(Q.get('tz') || '0.03');
    const cy = parseFloat(Q.get('cy') || '1.38');
    cam.position.set(Math.sin(yaw) * d, cy, Math.cos(yaw) * d + tz);
    cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
