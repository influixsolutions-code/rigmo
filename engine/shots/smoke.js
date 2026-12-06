import { renderer3 } from '../shotkit.js';
let r, s, c, m;
export default {
  async init(root, { THREE }) { r = renderer3(THREE, root); s = new THREE.Scene(); s.background = new THREE.Color('#0B1A3A'); c = new THREE.PerspectiveCamera(30, 1080/1920, 0.1, 50); c.position.set(0,1,5); m = new THREE.Mesh(new THREE.SphereGeometry(0.5), new THREE.MeshToonMaterial({color:'#5BB8F5'})); m.position.y=1; s.add(m, new THREE.DirectionalLight('#fff', 3)); },
  frame(lt) { r.render(s, c); },
};
