// Test shot for Rig (single skinned body). Sequence 0..1.6 s:
// 0-0.4 idle 3/4 front · 0.4-0.8 turn to profile + x-ray + lowerBack highlight · 0.8-1.2 squat 3/4 · 1.2-1.6 overheadStretch front
// Debug: ?shot=rig&pose=armsCrossed&yaw=0.6  (fixed pose and angle) · &focus=wristR&d=0.7 (close-up on a bone) · &skin=%23F59B5B
// Perf:  ?shot=rig&perf=1  -> renders a 15 s clip in-page (450 frames, every pose + x-ray) and logs timings to the console.
import { renderer3, prog, ease, lerp } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';

let THREE, r, scene, cam, rig, kit, Q;

function frame(lt) {
  const P = rig.POSES;
  let tgtZ = 0, pose, yaw, tgtY = 0.93, dist = 5.0, camY = 1.05, xr = 0, hl = 0;
  if (Q.get('pose')) {
    pose = P[Q.get('pose')] || {}; if (Q.get('pose2')) pose = rig.lerpPose(pose, P[Q.get('pose2')], parseFloat(Q.get('k') || '0.5')); yaw = parseFloat(Q.get('yaw') || '0.55'); xr = parseFloat(Q.get('xray') || '0');
    hl = xr; if (Q.get('pose') === 'squat') { tgtY = 0.7; dist = 4.4; }
    if (Q.get('ty')) tgtY = camY = parseFloat(Q.get('ty')); if (Q.get('d')) dist = parseFloat(Q.get('d'));
  } else {
    // camera yaw: 3/4 front (0.6) -> profile (PI/2) -> 3/4 (0.65) -> front (0)
    const a1 = ease.inOut(prog(lt, 0.4, 0.72)), a2 = ease.inOut(prog(lt, 0.8, 1.05)), a3 = ease.inOut(prog(lt, 1.2, 1.38));
    yaw = lerp(lerp(lerp(0.6, Math.PI / 2, a1), 0.65, a2), 0.0, a3);
    xr = ease.out(prog(lt, 0.42, 0.68)) * (1 - ease.inOut(prog(lt, 0.8, 0.95)));
    hl = ease.out(prog(lt, 0.5, 0.72)) * (1 - ease.inOut(prog(lt, 0.8, 0.95)));
    const k1 = ease.inOut(prog(lt, 0.8, 1.08)), k2 = ease.inOut(prog(lt, 1.2, 1.42));
    pose = k2 > 0 ? rig.lerpPose(P.squat, P.overheadStretch, k2) : rig.lerpPose(P.idle, P.squat, k1);
    tgtY = lerp(lerp(0.93, 0.78, k1), 0.97, k2); dist = lerp(lerp(5.0, 5.3, k1), 5.25, k2); camY = lerp(lerp(1.05, 1.0, k1), 1.1, k2); tgtZ = lerp(0.22 * k1, 0, k2);
  }
  rig.setPose(pose);
  rig.setXray(xr);
  rig.highlight('lowerBack', hl);
  kit.update();
  cam.position.set(Math.sin(yaw) * dist, camY, Math.cos(yaw) * dist + tgtZ);
  cam.lookAt(0, tgtY, tgtZ);
  if (Q.get('focus')) { // debug close-up on a bone: ?focus=wristR&d=0.6
    const f = rig.bones[Q.get('focus')].getWorldPosition(new THREE.Vector3());
    const pitch = parseFloat(Q.get('pitch') || '0');
    cam.position.set(f.x + Math.sin(yaw) * Math.cos(pitch) * dist, f.y + Math.sin(pitch) * dist, f.z + Math.cos(yaw) * Math.cos(pitch) * dist);
    cam.lookAt(f);
  }
  r.render(scene, cam);
}

// 15 s / 450 frames: cycles every pose (incl. armsCrossed -> overheadStretch, the slerp case) with x-ray pulses;
// gl.finish() after each frame so the numbers are real GPU+CPU time per frame
function perfTest() {
  const P = rig.POSES, seq = [P.idle, P.armsCrossed, P.overheadStretch, P.squat, P.pointing, P.idle];
  const gl = r.getContext(), times = [];
  for (let i = 0; i < 450; i++) {
    const t = i / 30, u = (t / 15) * (seq.length - 1), k = Math.min(seq.length - 2, Math.floor(u));
    const t0 = performance.now();
    rig.setPose(rig.lerpPose(seq[k], seq[k + 1], ease.inOut(u - k)));
    const x = Math.max(0, Math.sin(t * 0.9)); rig.setXray(x); rig.highlight('lowerBack', x);
    kit.update();
    cam.position.set(Math.sin(t * 0.4) * 5, 1.05, Math.cos(t * 0.4) * 5); cam.lookAt(0, 0.93, 0);
    r.render(scene, cam); gl.finish();
    times.push(performance.now() - t0);
  }
  const s = [...times].sort((a, b) => a - b), mean = times.reduce((a, b) => a + b, 0) / times.length;
  const first = times.slice(0, 225).reduce((a, b) => a + b, 0) / 225, last = times.slice(225).reduce((a, b) => a + b, 0) / 225;
  const res = { frames: times.length, meanMs: +mean.toFixed(2), p50: +s[225].toFixed(2), p95: +s[427].toFixed(2), max: +s[449].toFixed(2), firstHalf: +first.toFixed(2), secondHalf: +last.toFixed(2), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null, programs: r.info.programs.length, geometries: r.info.memory.geometries };
  console.warn('rig perf', JSON.stringify(res));
}

export default {
  async init(root, ctx) {
    THREE = ctx.THREE;
    Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root);
    r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene();
    scene.background = new THREE.Color('#0B1A3A');
    cam = new THREE.PerspectiveCamera(30, ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {});
    rig = kit.rig;
    if (Q.get('skin')) rig.setSkin(Q.get('skin'));
    console.warn('rig build', JSON.stringify(rig.stats));
    cam.position.set(3, 1.05, 4); cam.lookAt(0, 0.93, 0);
    const tw = performance.now(); kit.prewarm(r, cam);
    console.warn('rig prewarm ms', Math.round(performance.now() - tw));
    if (Q.get('perf')) perfTest();
  },
  frame,
};
