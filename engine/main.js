// Scene host: loads one scene (?scene=ex-squat) or one shot (?shot=rig) and exposes window.seek(t) to the renderer.
// Math.random is replaced by a seeded generator before any scene import, so every frame is deterministic.
let seed = 20261224;
Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const Q = new URLSearchParams(location.search);
const NAMES = Q.get('shot') ? ['t-shot'] : [Q.get('scene') || 'ex-squat'];
const stage = document.getElementById('stage');
const scenes = [];
async function init() {
  for (const n of NAMES) {
    const mod = (await import(`./scenes/${n}.js`)).default;
    const layer = document.createElement('div');
    layer.className = 'layer'; layer.dataset.scene = n; stage.appendChild(layer);
    const ctx = { layer, name: n };
    await mod.init(ctx);
    scenes.push({ n, mod, ctx, on: false });
  }
  await document.fonts.ready;
  window.SCENES = scenes.map((s) => ({ n: s.n, t0: s.mod.t0, t1: s.mod.t1 }));
  window.READY = true;
}
window.seek = async (t) => {
  for (const s of scenes) {
    const on = t >= s.mod.t0 && t < s.mod.t1;
    if (on !== s.on) { s.ctx.layer.style.display = on ? 'block' : 'none'; s.on = on; }
    if (on) await s.mod.frame(t, s.ctx);
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return true;
};
init().catch((e) => { console.error(e); window.READY_ERROR = String(e && e.stack || e); });
