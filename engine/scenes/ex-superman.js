// Frame scene for the "superman" exercise clip (prone Y raise) (app): renders shots/ex-superman.js over 0..60 s (t-shot.js only covers 1.6 s).
//   node render.mjs --scene ex-superman --stills 0,0.9,1.8 --out out/ex-superman/s1
//   node render.mjs --scene ex-superman --from 0 --to 6 --out out/ex-superman/loop.mp4
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
let mod, root;
export default {
  t0: 0, t1: 60,
  async init({ layer }) {
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#0B1A3A';
    layer.appendChild(root);
    mod = (await import('../shots/ex-superman.js')).default;
    await mod.init(root, shotCtx(THREE));
  },
  async frame(t) { await mod.frame(t); },
};
