// Shared kit for 1080x1920 shots. Everything must be a pure function of the local time lt.
export const W = 1080, H = 1920;
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, k) => a + (b - a) * k;
export const prog = (t, t0, t1) => clamp((t - t0) / (t1 - t0));
export const ease = {
  out: (k) => 1 - Math.pow(1 - k, 3), in: (k) => k * k * k,
  inOut: (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2),
  expoOut: (k) => (k >= 1 ? 1 : 1 - Math.pow(2, -10 * k)), expoIn: (k) => (k <= 0 ? 0 : Math.pow(2, 10 * k - 10)),
  back: (k) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2); },
  spring: (k) => (k >= 1 ? 1 : 1 - Math.exp(-6.5 * k) * Math.cos(10.5 * k)),
};
/** seeded deterministic RNG (never use Math.random in shots) */
export function rng(seed = 1) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
export function el(tag, css, parent, html) { const e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; if (parent) parent.appendChild(e); return e; }
/** three.js 1080x1920 renderer appended to root (preserveDrawingBuffer for capture) */
export function renderer3(THREE, root) {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(1); r.setSize(W, H); r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
  r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.domElement.style.cssText = 'position:absolute;inset:0;width:1080px;height:1920px';
  root.appendChild(r.domElement); return r;
}
export const shotCtx = (THREE) => ({ THREE, W, H });
