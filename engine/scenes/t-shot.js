// Single-shot test: ?shot=x01 -> the shot full-screen at 1080x1920; local clock = t (0 .. 1.6 s).
import * as THREE from 'three';
import { shotCtx } from '../shotkit.js';
const id = new URLSearchParams(location.search).get('shot');
let mod, root;
export default {
  t0: 0, t1: 1.6,
  async init({ layer }) {
    layer.style.background = 'radial-gradient(120% 70% at 50% 45%, #0E1A33 0%, #070B14 55%, #030509 100%)';
    root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px;overflow:hidden;background:#000';
    layer.appendChild(root);
    mod = (await import(`../shots/${id}.js`)).default;
    await mod.init(root, shotCtx(THREE));
  },
  async frame(t) { await mod.frame(t); },
};
