// Debug wrapper: contact check for the app exercise loops. Renders shots/<mv>.js with the mat / wall hidden and a red line
// on the contact plane, camera exactly IN that plane (so the plane projects to one line: anything past the line sinks in).
//   node render.mjs --scene ex-chk --stills 0,1.2 --query "mv=ex-bridge&chk=floor&cz=0.4&cx=1.6" --out out/ex-bridge/chk
//   chk=floor : plane y = mat top, camera at (cx, top, cz) looking -x   (side view)
//   chk=wall  : plane z = wall face, camera at (cx, cy, wallZ) looking -x; &cy= &ly= camera / look height
//   &zoom=<fov deg> (default 12)   &keep=1 keeps the mat / wall visible
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
let mod, root;
const Q = new URLSearchParams(location.search);
const num = (k, d) => (Q.get(k) != null ? parseFloat(Q.get(k)) : d);
let line = null, info = null;
function chkRender(orig, scene, cam) {
  if (!info) {
    info = {};
    scene.traverse((o) => {
      if (o.name === 'mat' || o.name === 'wall' || o.name === 'floor') {
        const b = new THREE.Box3().setFromObject(o);
        info[o.name] = b;
        if (!Q.get('keep')) o.visible = false;
      }
    });
    const chk = Q.get('chk') || 'floor';
    const pts = [];
    if (chk === 'wall') { const z = Q.get('wp') != null ? parseFloat(Q.get('wp')) : Q.get('wf') === 'min' ? info.wall.min.z : info.wall.max.z; info.plane = z; for (const y of [-1, 3]) pts.push(new THREE.Vector3(0, y, z)); }
    else { const y = info.mat ? info.mat.max.y : info.floor ? info.floor.max.y : 0; info.plane = y; for (const z of [-4, 4]) pts.push(new THREE.Vector3(0, y, z)); }
    line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xff2020, depthTest: false }));
    line.renderOrder = 999; scene.add(line);
    console.warn('[chk]', chk, 'plane', info.plane.toFixed(4), info.mat ? 'mat y ' + info.mat.max.y.toFixed(4) + ' z ' + info.mat.min.z.toFixed(2) + '..' + info.mat.max.z.toFixed(2) : '', info.wall ? 'wall z ' + info.wall.max.z.toFixed(4) : '');
  }
  const chk = Q.get('chk') || 'floor';
  cam.fov = num('zoom', 12); cam.up.set(0, 1, 0); cam.updateProjectionMatrix();
  if (chk === 'wall') {
    const z = info.plane, cy = num('cy', 0.8), ly = num('ly', cy);
    cam.position.set(num('cx', 6), cy, z); cam.lookAt(0, ly, z);
  } else {
    const y = info.plane, cz = num('cz', 0);
    cam.position.set(num('cx', 6), y, cz); cam.lookAt(0, y, cz);
  }
  return orig(scene, cam);
}
class ChkRenderer extends THREE.WebGLRenderer {
  constructor(o) { super(o); const orig = this.render.bind(this); this.render = (s, c) => chkRender(orig, s, c); }
}
const T2 = { ...THREE, WebGLRenderer: ChkRenderer };
export default {
  t0: 0, t1: 60,
  async init({ layer }) {
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#0B1A3A';
    layer.appendChild(root);
    mod = (await import('../shots/' + (Q.get('mv') || 'ex-bridge') + '.js')).default;
    await mod.init(root, { ...shotCtx(THREE), THREE: T2 });
  },
  async frame(t) { await mod.frame(t); },
};
