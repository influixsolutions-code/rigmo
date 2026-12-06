// Frame scene for the "plank" exercise clip (forearm plank hold) (app): renders shots/ex-plank.js over 0..60 s (t-shot.js only covers 1.6 s).
//   node render.mjs --scene ex-plank --stills 0,1,2,3 --out out/ex-plank/s1
//   node render.mjs --scene ex-plank --from 0 --to 4 --out out/ex-plank/loop.mp4
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
let mod, root;
export default {
  t0: 0, t1: 60,
  async init({ layer }) {
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#0B1A3A';
    layer.appendChild(root);
    mod = (await import('../shots/ex-plank.js')).default;
    await mod.init(root, shotCtx(THREE));
  },
  async frame(t) { await mod.frame(t); },
};
