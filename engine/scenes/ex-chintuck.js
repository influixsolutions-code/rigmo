// Frame scene for the "chintuck" exercise clip (app): renders shots/ex-chintuck.js over 0..60 s (t-shot.js only covers 1.6 s).
//   node render.mjs --scene ex-chintuck --stills 0,0.8,1.8 --out out/ex-chintuck/s1
//   node render.mjs --scene ex-chintuck --from 0 --to 5 --out out/ex-chintuck/loop.mp4
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
let mod, root;
export default {
  t0: 0, t1: 60,
  async init({ layer }) {
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#0B1A3A';
    layer.appendChild(root);
    mod = (await import('../shots/ex-chintuck.js')).default;
    await mod.init(root, shotCtx(THREE));
  },
  async frame(t) { await mod.frame(t); },
};
