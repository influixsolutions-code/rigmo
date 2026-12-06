// Pose lab: ?shot=pose-lab&base=<POSE>&p=<partial pose json, right arm mirrored automatically>&yaw=..&ty=..&d=..&xray=..&hl=region
//   &props=chair,wall,mat  -> props from rig/props.js (chair at origin, wall at rig.WALL_Z, mat under Rig)
//   &props=wallUp,mat,desk -> wall at +z (rig.UPWALL_Z, facing Rig; &wc=hex wall colour), mat against it; desk+laptop at rig.DESK.z
//   &base2=..&k=..&gb=1 -> blend with rig.blendGround(..., { wallUp }) (per-frame groundPose, no floor/wall penetration)
//   &cy=..  camera height (default = ty) · &rep=1 -> logs (warn) the lowest point per joint
import { renderer3 } from '../shotkit.js';
import { addRigToScene } from '../rig/rig.js';
import { createChair, createWall, createMat, createDesk } from '../rig/props.js';
let THREE, r, scene, cam, rig, kit, Q, mat;
export default {
  async init(root, ctx) {
    THREE = ctx.THREE; Q = new URLSearchParams(location.search);
    r = renderer3(THREE, root); r.toneMapping = THREE.NoToneMapping;
    scene = new THREE.Scene(); scene.background = new THREE.Color(Q.get('bg') || '#0B1A3A');
    cam = new THREE.PerspectiveCamera(parseFloat(Q.get('fov') || '30'), ctx.W / ctx.H, 0.1, 50);
    kit = addRigToScene(THREE, scene, {}); rig = kit.rig;
    const props = (Q.get('props') || '').split(',').filter(Boolean);
    const o = { uniforms: rig.uniforms };
    if (props.includes('chair')) scene.add(createChair(THREE, o));
    if (props.includes('wall')) { const w = createWall(THREE, o); w.position.z = rig.WALL_Z; scene.add(w); }
    if (props.includes('wallUp')) { const w = createWall(THREE, { ...o, color: Q.get('wc') ? '#' + Q.get('wc') : '#7C93C4' }); w.rotation.y = Math.PI; w.position.z = rig.UPWALL_Z; scene.add(w); }
    if (props.includes('desk')) { const d = createDesk(THREE, o); d.position.z = rig.DESK.z; scene.add(d); }
    if (props.includes('mat')) { mat = createMat(THREE, o); if (props.includes('wallUp')) mat.position.z = rig.UPWALL_Z - 0.95 - 0.005; scene.add(mat); rig.group.position.y = mat.userData.top; }
    kit.prewarm(r, cam);
  },
  frame() {
    let base = rig.POSES[Q.get('base') || 'idle'];
    if (Q.get('base2')) base = Q.get('gb') ? rig.blendGround(base, rig.POSES[Q.get('base2')], parseFloat(Q.get('k') || '0.5'), { wallUp: rig.UPWALL_Z })
      : rig.lerpPose(base, rig.POSES[Q.get('base2')], parseFloat(Q.get('k') || '0.5')); // &base2=..&k=.. blend test
    const p = JSON.parse(Q.get('p') || '{}');
    const m = (v) => [v[0], -v[1], -v[2]];
    for (const [a, b] of [['shoulderL', 'shoulderR'], ['elbowL', 'elbowR'], ['wristL', 'wristR']]) if (p[a] && !p[b]) p[b] = m(p[a]);
    if (p.handL && !p.handR) p.handR = p.handL;
    rig.setPose({ ...base, ...p });
    if (Q.get('rep')) {
      const ms = rig.measure({ ...base, ...p }); rig.setPose({ ...base, ...p });
      console.warn('[rep]', Q.get('base'), Object.entries(ms.y).map(([k, v]) => `${k}:${v.toFixed(3)}/${ms.z[k].toFixed(2)}`).join(' '), JSON.stringify(base.root || {}));
    }
    if (Q.get('cav')) rig.materials.skin.uniforms.uCavInk.value = parseFloat(Q.get('cav'));
    if (Q.get('nool')) { rig.meshes.outlineBody.visible = false; }
    rig.setXray(parseFloat(Q.get('xray') || '0'));
    if (Q.get('hl')) for (const h of Q.get('hl').split(',')) rig.highlight(h, 1);
    kit.update();
    const yaw = parseFloat(Q.get('yaw') || '0.5'), d = parseFloat(Q.get('d') || '5'), ty = parseFloat(Q.get('ty') || '0.93'), tz = parseFloat(Q.get('tz') || '0');
    cam.position.set(Math.sin(yaw) * d, parseFloat(Q.get('cy') || ty), Math.cos(yaw) * d + tz); cam.lookAt(0, ty, tz);
    r.render(scene, cam);
  },
};
