// Frame scene for the "catcow" exercise clip (cat-cow pe patru labe) (app): renders shots/ex-catcow.js over 0..60 s (t-shot.js only covers 1.6 s).
//   node render.mjs --scene ex-catcow --stills 0,1.5,3.8 --out out/ex-catcow/s1
//   node render.mjs --scene ex-catcow --from 0 --to 5 --out out/ex-catcow/loop.mp4
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
let mod, root;
export default {
  t0: 0, t1: 60,
  async init({ layer }) {
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#0B1A3A';
    layer.appendChild(root);
    mod = (await import('../shots/ex-catcow.js')).default;
    await mod.init(root, shotCtx(THREE));
  },
  async frame(t) { await mod.frame(t); },
};
