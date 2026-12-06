// Rig: one continuous body, sculpted procedurally (SDF + smooth union), polygonised with surface nets and
// bound to a THREE.Skeleton with weights computed from the sculpted primitives (2-4 influences, smooth falloff).
// The pants are a second SkinnedMesh on the same skeleton. Custom cel-shading (3 steps + highlight + lime rim +
// ink in creases) and an inverted-hull outline (separate SkinnedMesh, extruded along normals in clip space,
// constant thickness in pixels).
// API: createRig(THREE, opts) -> { group, setPose, POSES, lerpPose, setXray, highlight, setSkin, prewarm, dispose }
//      addRigToScene(THREE, scene, opts) -> { rig, lights, shadow, update, prewarm, dispose }   (one-line setup for clips)
// Poses may also carry handL / handR: [curl, indexCurl, thumbFold] (0 = open, 1 = fist); lerpPose slerps every joint.
// Perf (Chrome headless, 1080x1920): build ~2.7 s once; ~0.8 ms/frame (p95 1.4 ms, max 3 ms) over a 450-frame / 15 s
// test after prewarm(), no drift between halves. Call prewarm(renderer, camera) once, else the first x-ray frame
// compiles the bone shaders (~1 s hitch). Test: node render.mjs --stills 0.2 --query "shot=rig&perf=1" --out out/dbg

export function createRig(THREE, opts = {}) {
  const C = Object.assign({
    skin: '#5BB8F5', band: '#C6F432', pants: '#474C56', shoe: '#F4F6F9', ink: '#05070F', rim: '#C6F432',
    outline: 4.6, res: 0.0062, armBind: 35,
  }, opts);
  const t0 = performance.now();

  // ---------------------------------------------------------------- vector helpers
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const mir = (a) => [-a[0], a[1], a[2]];
  const comb = (...t) => { let r = [0, 0, 0]; for (let i = 0; i < t.length; i += 2) r = add(r, mul(t[i], t[i + 1])); return r; };
  const smin = (a, b, k) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
  const smax = (a, b, k) => -smin(-a, -b, k);
  const clampN = (x, a, b) => Math.min(b, Math.max(a, x));

  // ---------------------------------------------------------------- SDF primitives (numeric, fast)
  const bbOf = (c, r) => [c[0] - r, c[1] - r, c[2] - r, c[0] + r, c[1] + r, c[2] + r];
  const bbU = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])];
  // axes = [u,v,w] unit vectors (local x,y,z); r = radii along them
  function ellipsoid(c, r, axes) {
    const [u, v, w] = axes || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const [cx, cy, cz] = c, [rx, ry, rz] = r;
    return {
      bb: bbOf(c, Math.max(rx, ry, rz)),
      d(x, y, z) {
        const px = x - cx, py = y - cy, pz = z - cz;
        const a = (px * u[0] + py * u[1] + pz * u[2]), b = (px * v[0] + py * v[1] + pz * v[2]), e = (px * w[0] + py * w[1] + pz * w[2]);
        const k0 = Math.sqrt((a / rx) ** 2 + (b / ry) ** 2 + (e / rz) ** 2);
        const k1 = Math.sqrt((a / (rx * rx)) ** 2 + (b / (ry * ry)) ** 2 + (e / (rz * rz)) ** 2);
        return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
      },
    };
  }
  function roundCone(a, b, r1, r2) {
    const ba = sub(b, a), l2 = dot(ba, ba), rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
    const R = Math.max(r1, r2);
    return {
      bb: bbU(bbOf(a, r1), bbOf(b, r2)),
      d(x, y, z) {
        const pax = x - a[0], pay = y - a[1], paz = z - a[2];
        const yy = pax * ba[0] + pay * ba[1] + paz * ba[2], zz = yy - l2;
        const qx = pax * l2 - ba[0] * yy, qy = pay * l2 - ba[1] * yy, qz = paz * l2 - ba[2] * yy;
        const x2 = qx * qx + qy * qy + qz * qz, y2 = yy * yy * l2, z2 = zz * zz * l2;
        const k = Math.sign(rr) * rr * rr * x2;
        if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
        if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
        return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1;
      }, R,
    };
  }
  function roundBox(c, half, axes, rr) {
    const [u, v, w] = axes || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const hx = half[0] - rr, hy = half[1] - rr, hz = half[2] - rr;
    return {
      bb: bbOf(c, Math.hypot(half[0], half[1], half[2])),
      d(x, y, z) {
        const px = x - c[0], py = y - c[1], pz = z - c[2];
        const qx = Math.abs(px * u[0] + py * u[1] + pz * u[2]) - hx, qy = Math.abs(px * v[0] + py * v[1] + pz * v[2]) - hy, qz = Math.abs(px * w[0] + py * w[1] + pz * w[2]) - hz;
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
        return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(qx, qy, qz), 0) - rr;
      },
    };
  }
  // capped cylinder along axis 'ax' through c (radius R, half length H, rounding rr)
  function cylinder(c, ax, R, H, rr) {
    return {
      bb: bbOf(c, Math.hypot(R, H) + 0.01),
      d(x, y, z) {
        const px = x - c[0], py = y - c[1], pz = z - c[2];
        const a = px * ax[0] + py * ax[1] + pz * ax[2];
        const rx = px - ax[0] * a, ry = py - ax[1] * a, rz = pz - ax[2] * a;
        const dx = Math.sqrt(rx * rx + ry * ry + rz * rz) - (R - rr), dy = Math.abs(a) - (H - rr);
        return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - rr;
      },
    };
  }
  // orthonormal frame with v along 'dir' (local y), w close to 'fwd'
  function frameAlong(dir, fwd = [0, 0, 1]) {
    const v = nrm(dir); let u = nrm(cross(v, fwd)); const w = cross(u, v); return [u, v, w];
  }
  const rotZ = (a) => [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]];

  // ---------------------------------------------------------------- model = list of blended primitives with bone tags
  function Model() { return { adds: [], subs: [], post: null }; }
  const P = (m, prim, k, bones, line) => { m.adds.push({ ...prim, d: prim.d, k, bones, line }); return m; };
  const S = (m, prim, k) => { m.subs.push({ ...prim, d: prim.d, k }); return m; };
  function bbDist(bb, x, y, z) {
    const dx = Math.max(bb[0] - x, 0, x - bb[3]), dy = Math.max(bb[1] - y, 0, y - bb[4]), dz = Math.max(bb[2] - z, 0, z - bb[5]);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  function evalM(m, adds, subs, x, y, z) {
    let d = 1e9;
    for (let i = 0; i < adds.length; i++) {
      const e = adds[i];
      if (bbDist(e.bb, x, y, z) >= d + e.k) continue;
      d = smin(d, e.d(x, y, z), e.k);
    }
    for (let i = 0; i < subs.length; i++) {
      const e = subs[i];
      if (bbDist(e.bb, x, y, z) >= e.k - d) continue;
      d = smax(d, -e.d(x, y, z), e.k);
    }
    return m.post ? m.post(d, x, y, z) : d;
  }
  const sdfOf = (m) => (x, y, z) => evalM(m, m.adds, m.subs, x, y, z);

  // ---------------------------------------------------------------- polygonizer: block-sparse surface nets
  function polygonize(m, b0, b1, h) {
    const B = 4;
    const nbx = Math.ceil((b1[0] - b0[0]) / (h * B)), nby = Math.ceil((b1[1] - b0[1]) / (h * B)), nbz = Math.ceil((b1[2] - b0[2]) / (h * B));
    const nx = nbx * B + 1, ny = nby * B + 1, nz = nbz * B + 1;
    const cx = nbx + 1, cy = nby + 1;
    const coarse = new Float32Array((nbx + 1) * (nby + 1) * (nbz + 1));
    for (let k = 0; k <= nbz; k++) for (let j = 0; j <= nby; j++) for (let i = 0; i <= nbx; i++)
      coarse[i + cx * (j + cy * k)] = evalM(m, m.adds, m.subs, b0[0] + i * B * h, b0[1] + j * B * h, b0[2] + k * B * h);
    const V = new Float32Array(nx * ny * nz).fill(NaN);
    const id = (i, j, k) => i + nx * (j + ny * k);
    const bs = B * h, diag = bs * Math.sqrt(3);
    for (let bk = 0; bk < nbz; bk++) for (let bj = 0; bj < nby; bj++) for (let bi = 0; bi < nbx; bi++) {
      let mn = 1e9;
      for (let c = 0; c < 8; c++) mn = Math.min(mn, Math.abs(coarse[(bi + (c & 1)) + cx * ((bj + ((c >> 1) & 1)) + cy * (bk + (c >> 2)))]));
      if (mn > diag * 1.6) continue;
      const bb = [b0[0] + bi * bs, b0[1] + bj * bs, b0[2] + bk * bs, b0[0] + (bi + 1) * bs, b0[1] + (bj + 1) * bs, b0[2] + (bk + 1) * bs];
      const lim = 2.5 * diag;
      const boxD = (e) => {
        const dx = Math.max(e.bb[0] - bb[3], 0, bb[0] - e.bb[3]), dy = Math.max(e.bb[1] - bb[4], 0, bb[1] - e.bb[4]), dz = Math.max(e.bb[2] - bb[5], 0, bb[2] - e.bb[5]);
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
      };
      const adds = m.adds.filter((e) => boxD(e) <= lim + e.k), subs = m.subs.filter((e) => boxD(e) <= lim + e.k);
      for (let k = 0; k <= B; k++) for (let j = 0; j <= B; j++) for (let i = 0; i <= B; i++) {
        const gi = bi * B + i, gj = bj * B + j, gk = bk * B + k, q = id(gi, gj, gk);
        if (V[q] === V[q]) continue;
        V[q] = adds.length ? evalM(m, adds, subs, b0[0] + gi * h, b0[1] + gj * h, b0[2] + gk * h) : 1;
      }
    }
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const q = id(i, j, k); if (V[q] === V[q]) continue;
      V[q] = coarse[Math.round(i / B) + cx * (Math.round(j / B) + cy * Math.round(k / B))];
    }
    // vertices
    const cid = (i, j, k) => i + (nx - 1) * (j + (ny - 1) * k);
    const cellV = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
    const pos = [];
    const CO = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const ED = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const g = new Float32Array(8);
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      let mask = 0;
      for (let c = 0; c < 8; c++) { g[c] = V[id(i + CO[c][0], j + CO[c][1], k + CO[c][2])]; if (g[c] < 0) mask |= 1 << c; }
      if (mask === 0 || mask === 255) continue;
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const [a, b] of ED) {
        if ((g[a] < 0) === (g[b] < 0)) continue;
        const t = g[a] / (g[a] - g[b]);
        sx += CO[a][0] + (CO[b][0] - CO[a][0]) * t; sy += CO[a][1] + (CO[b][1] - CO[a][1]) * t; sz += CO[a][2] + (CO[b][2] - CO[a][2]) * t; n++;
      }
      cellV[cid(i, j, k)] = pos.length / 3;
      pos.push(b0[0] + (i + sx / n) * h, b0[1] + (j + sy / n) * h, b0[2] + (k + sz / n) * h);
    }
    const idx = [];
    const quad = (a, b, c, d) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; idx.push(a, b, c, a, c, d); };
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const v0 = V[id(i, j, k)] < 0;
      if (v0 !== (V[id(i + 1, j, k)] < 0)) quad(cellV[cid(i, j - 1, k - 1)], cellV[cid(i, j, k - 1)], cellV[cid(i, j, k)], cellV[cid(i, j - 1, k)]);
      if (v0 !== (V[id(i, j + 1, k)] < 0)) quad(cellV[cid(i - 1, j, k - 1)], cellV[cid(i, j, k - 1)], cellV[cid(i, j, k)], cellV[cid(i - 1, j, k)]);
      if (v0 !== (V[id(i, j, k + 1)] < 0)) quad(cellV[cid(i - 1, j - 1, k)], cellV[cid(i, j - 1, k)], cellV[cid(i, j, k)], cellV[cid(i - 1, j, k)]);
    }
    // project to the surface + gradient normals
    const f = sdfOf(m), e = h * 0.4;
    const nv = pos.length / 3, P3 = new Float32Array(pos), N3 = new Float32Array(nv * 3);
    const grad = (x, y, z) => [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
    for (let v = 0; v < nv; v++) {
      let x = P3[v * 3], y = P3[v * 3 + 1], z = P3[v * 3 + 2];
      for (let it = 0; it < 2; it++) {
        const d = f(x, y, z), gr = grad(x, y, z), gl = Math.hypot(gr[0], gr[1], gr[2]) / (2 * e);
        if (gl < 1e-6) break;
        const s = clampN(d / gl, -h, h) / (gl * 2 * e);
        x -= gr[0] * s; y -= gr[1] * s; z -= gr[2] * s;
      }
      const gr = nrm(grad(x, y, z));
      P3[v * 3] = x; P3[v * 3 + 1] = y; P3[v * 3 + 2] = z; N3[v * 3] = gr[0]; N3[v * 3 + 1] = gr[1]; N3[v * 3 + 2] = gr[2];
    }
    // orient + choose short diagonal
    const I = new Uint32Array(idx.length);
    for (let t = 0; t < idx.length; t += 6) {
      let [a, b, c, a2, c2, d] = idx.slice(t, t + 6);
      const L = (p, q) => Math.hypot(P3[p * 3] - P3[q * 3], P3[p * 3 + 1] - P3[q * 3 + 1], P3[p * 3 + 2] - P3[q * 3 + 2]);
      let tris = L(a, c) <= L(b, d) ? [a, b, c, a, c, d] : [a, b, d, b, c, d];
      // orientation from first triangle vs normals
      const [p, q, r] = tris;
      const u = [P3[q * 3] - P3[p * 3], P3[q * 3 + 1] - P3[p * 3 + 1], P3[q * 3 + 2] - P3[p * 3 + 2]];
      const w = [P3[r * 3] - P3[p * 3], P3[r * 3 + 1] - P3[p * 3 + 1], P3[r * 3 + 2] - P3[p * 3 + 2]];
      const fn = cross(u, w), vn = [N3[p * 3] + N3[q * 3] + N3[r * 3], N3[p * 3 + 1] + N3[q * 3 + 1] + N3[r * 3 + 1], N3[p * 3 + 2] + N3[q * 3 + 2] + N3[r * 3 + 2]];
      if (dot(fn, vn) < 0) tris = [tris[0], tris[2], tris[1], tris[3], tris[5], tris[4]];
      I.set(tris, t);
    }
    return { pos: P3, nor: N3, idx: I, f };
  }

  // cavity (SDF ambient occlusion) per vertex: 1 = open, ->0 = crease
  function cavity(f, pos, nor) {
    const n = pos.length / 3, out = new Float32Array(n);
    const H = [0.005, 0.01, 0.018];
    for (let v = 0; v < n; v++) {
      let occ = 0;
      for (let i = 0; i < H.length; i++) {
        const d = f(pos[v * 3] + nor[v * 3] * H[i], pos[v * 3 + 1] + nor[v * 3 + 1] * H[i], pos[v * 3 + 2] + nor[v * 3 + 2] * H[i]);
        occ += Math.max(0, H[i] - d) / H[i] * [0.5, 0.3, 0.2][i];
      }
      out[v] = clampN(1 - occ * 2.2, 0, 1);
    }
    return out;
  }

  // ---------------------------------------------------------------- skeleton (bind pose: arms 35° out)
  const A = C.armBind * Math.PI / 180;
  const dirL = [Math.sin(A), -Math.cos(A), 0], dirR = mir(dirL);
  const SH = [0.19, 1.445, -0.012], UA = 0.29, FA = 0.255;
  const JP = {
    hips: [0, 0.975, 0], spine: [0, 1.10, -0.005], chest: [0, 1.27, -0.01], neck: [0, 1.49, -0.015], head: [0, 1.605, -0.005],
    shoulderL: SH, elbowL: add(SH, mul(dirL, UA)), wristL: add(SH, mul(dirL, UA + FA)),
    hipL: [0.093, 0.925, 0], kneeL: [0.1, 0.51, 0.008], ankleL: [0.105, 0.098, -0.022],
  };
  JP.shoulderR = mir(JP.shoulderL); JP.elbowR = mir(JP.elbowL); JP.wristR = mir(JP.wristL);
  JP.hipR = mir(JP.hipL); JP.kneeR = mir(JP.kneeL); JP.ankleR = mir(JP.ankleL);
  const PARENT = { hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck', shoulderL: 'chest', elbowL: 'shoulderL', wristL: 'elbowL', shoulderR: 'chest', elbowR: 'shoulderR', wristR: 'elbowR', hipL: 'hips', kneeL: 'hipL', ankleL: 'kneeL', hipR: 'hips', kneeR: 'hipR', ankleR: 'kneeR' };
  const JOINTS = Object.keys(PARENT);
  const qArmL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), A);
  const qArmR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -A);
  const WQ = {}; for (const j of JOINTS) WQ[j] = /L$/.test(j) && /elbow|wrist/.test(j) ? qArmL : /R$/.test(j) && /elbow|wrist/.test(j) ? qArmR : new THREE.Quaternion();
  const REST_DROP = A - 13 * Math.PI / 180; // rest pose: arms at ~13° from the body
  const OFFSET = {
    shoulderL: [0.0, 0, -REST_DROP], shoulderR: [0.0, 0, REST_DROP],
    elbowL: [-0.16, 0, 0], elbowR: [-0.16, 0, 0], wristL: [0, 0, 0.0], wristR: [0, 0, 0.0],
  };

  // ---------------------------------------------------------------- BODY sculpt
  const body = Model();
  const k1 = 0.035, k2 = 0.025, k3 = 0.018;
  // head
  P(body, ellipsoid([0, 1.712, -0.012], [0.083, 0.102, 0.097]), k1, { head: 1 });
  P(body, ellipsoid([0, 1.645, 0.02], [0.062, 0.07, 0.072]), 0.045, { head: 1 });          // face / jaw mass
  P(body, ellipsoid([0, 1.592, 0.046], [0.03, 0.022, 0.03]), 0.03, { head: 1 });           // chin
  P(body, ellipsoid([0, 1.712, 0.062], [0.074, 0.022, 0.035]), 0.03, { head: 1 });         // brow ridge
  P(body, roundCone([0, 1.69, 0.084], [0, 1.655, 0.09], 0.008, 0.009), 0.03, { head: 1 }); // nose bridge (very soft)
  for (const s of [1, -1]) S(body, ellipsoid([s * 0.037, 1.688, 0.108], [0.026, 0.009, 0.01], rotZ(s * 0.18)), 0.012); // eye sockets
  // neck + traps + sternocleidomastoid
  P(body, roundCone([0, 1.46, -0.018], [0, 1.635, -0.012], 0.056, 0.047), k1, { neck: 1 }, 'neck');
  for (const s of [1, -1]) {
    P(body, roundCone([s * 0.042, 1.62, -0.02], [s * 0.016, 1.475, 0.045], 0.016, 0.014), 0.025, { neck: 1 }, 'scm' + s);
    P(body, ellipsoid([s * 0.085, 1.49, -0.04], [0.095, 0.042, 0.055], rotZ(s * -0.42)), 0.045, { neck: 0.35, chest: 0.65 }, 'trap' + s);
  }
  // torso
  P(body, ellipsoid([0, 1.315, -0.008], [0.15, 0.178, 0.104]), k1, { chest: 1 }, 'rib');                 // ribcage
  P(body, roundCone([-0.16, 1.452, -0.018], [0.16, 1.452, -0.018], 0.052, 0.052), 0.05, { chest: 1 }); // shoulder girdle
  for (const s of [1, -1]) {
    P(body, ellipsoid([s * 0.076, 1.362, 0.06], [0.09, 0.066, 0.046], rotZ(s * 0.2)), 0.045, { chest: 1 }, 'pec' + s);   // pecs
    P(body, ellipsoid([s * 0.112, 1.29, -0.035], [0.05, 0.15, 0.072], rotZ(s * -0.22)), 0.04, { chest: 0.75, spine: 0.25 }, 'lat' + s); // lats
    P(body, ellipsoid([s * 0.078, 1.37, -0.082], [0.062, 0.07, 0.03], rotZ(s * 0.25)), 0.035, { chest: 1 }, 'blade' + s); // shoulder blades
    P(body, ellipsoid([s * 0.03, 1.13, -0.068], [0.03, 0.14, 0.032]), 0.03, { spine: 0.7, hips: 0.15, chest: 0.15 }, 'erec' + s); // erectors
    P(body, ellipsoid([s * 0.098, 1.085, 0.012], [0.045, 0.085, 0.07], rotZ(s * 0.12)), 0.04, { spine: 0.6, hips: 0.4 }, 'obl' + s); // obliques
    for (let r = 0; r < 3; r++) P(body, ellipsoid([s * 0.035, 1.243 - r * 0.064, 0.069 - r * 0.002], [0.036, 0.037, 0.022]), 0.012, r === 0 ? { chest: 0.5, spine: 0.5 } : { spine: 1 }, 'abs' + s + r); // abs
  }
  P(body, ellipsoid([0, 1.115, -0.002], [0.116, 0.15, 0.085]), k1, { spine: 1 });     // abdomen
  P(body, ellipsoid([0, 1.035, 0.03], [0.072, 0.055, 0.05]), 0.03, { spine: 0.5, hips: 0.5 }); // lower belly
  P(body, ellipsoid([0, 0.965, -0.005], [0.138, 0.095, 0.095]), 0.05, { hips: 1 });   // pelvis (hidden by pants)
  // arms (bind pose)
  function arm(s) {
    const L = s > 0 ? 'L' : 'R';
    const dir = s > 0 ? dirL : dirR, Sp = JP['shoulder' + L], E = JP['elbow' + L], W = JP['wrist' + L];
    const out = nrm([dir[1] * -s, dir[0] * s, 0]).map((v) => v * 1); // lateral, perpendicular to arm in frontal plane
    const lat = s > 0 ? [Math.cos(A), Math.sin(A), 0] : [-Math.cos(A), Math.sin(A), 0];
    const F = frameAlong(dir, [0, 0, 1]);
    const ax = [lat, dir, [0, 0, 1]];
    const sh = 'shoulder' + L, el = 'elbow' + L, wr = 'wrist' + L;
    P(body, ellipsoid(comb(Sp, 1, dir, 0.035, lat, 0.012), [0.072, 0.09, 0.075], ax), 0.04, { [sh]: 0.75, chest: 0.25 }, 'delt' + L); // deltoid
    P(body, roundCone(add(Sp, mul(dir, 0.03)), E, 0.047, 0.037), k1, { [sh]: 1 });
    P(body, ellipsoid(comb(Sp, 1, dir, 0.155, [0, 0, 1], 0.022, lat, -0.004), [0.034, 0.085, 0.036], ax), 0.025, { [sh]: 1 }, 'bic' + L); // biceps
    P(body, ellipsoid(comb(Sp, 1, dir, 0.13, [0, 0, 1], -0.022, lat, 0.006), [0.038, 0.1, 0.034], ax), 0.025, { [sh]: 1 }, 'tri' + L);  // triceps
    P(body, roundCone(E, W, 0.038, 0.025), k1, { [el]: 1 });
    P(body, ellipsoid(comb(E, 1, dir, 0.07, [0, 0, 1], 0.008, lat, 0.006), [0.036, 0.08, 0.034], ax), 0.03, { [el]: 1 }, 'fore' + L); // forearm bulk
    // wrist stub: the hand itself is a separate articulated mitten (see buildHand), parented to the wrist bone
    P(body, ellipsoid(comb(W, 1, dir, 0.012), [0.021, 0.022, 0.029], ax), 0.014, { [wr]: 0.7, [el]: 0.3 });
    void out; void F;
  }
  arm(1); arm(-1);
  const bodySDF = sdfOf(body);

  // ---------------------------------------------------------------- PANTS sculpt
  const pants = Model();
  P(pants, ellipsoid([0, 0.965, -0.006], [0.156, 0.11, 0.113]), 0.05, { hips: 1 });
  P(pants, ellipsoid([0, 1.012, -0.006], [0.159, 0.035, 0.115]), 0.02, { hips: 1 }); // waistband
  for (const s of [1, -1]) {
    const L = s > 0 ? 'L' : 'R';
    P(pants, ellipsoid([s * 0.072, 0.895, -0.062], [0.078, 0.085, 0.062]), 0.05, { hips: 0.5, ['hip' + L]: 0.5 }); // glutes
    P(pants, roundCone([s * 0.093, 0.915, 0.0], [s * 0.1, 0.5, 0.004], 0.094, 0.073), 0.05, { ['hip' + L]: 1 });
    P(pants, roundCone([s * 0.1, 0.5, 0.004], [s * 0.106, 0.2, -0.012], 0.072, 0.062), 0.04, { ['knee' + L]: 1 });
    P(pants, ellipsoid([s * 0.106, 0.185, -0.012], [0.066, 0.05, 0.068]), 0.03, { ['knee' + L]: 1 });   // bunching above cuff
    P(pants, roundCone([s * 0.106, 0.15, -0.014], [s * 0.106, 0.095, -0.018], 0.051, 0.048), 0.012, { ['knee' + L]: 0.6, ['ankle' + L]: 0.4 }); // cuff
  }
  pants.post = (d, x, y) => Math.max(d, y - 1.04, 0.088 - y);

  // ---------------------------------------------------------------- SHOES (rigid, per foot)
  function shoeModel(s) {
    const m = Model(), x = s * 0.106;
    P(m, roundBox([x, 0.017, 0.052], [0.05, 0.017, 0.132], null, 0.016), 0.0, {});        // sole
    P(m, ellipsoid([x, 0.045, 0.102], [0.046, 0.036, 0.085]), 0.03, {});                     // toe box
    P(m, ellipsoid([x, 0.068, -0.025], [0.049, 0.062, 0.058]), 0.04, {});                    // heel / collar
    P(m, ellipsoid([x, 0.07, 0.04], [0.042, 0.04, 0.06]), 0.04, {});                         // instep
    m.post = (d, xx, y) => Math.max(d, -y);
    return m;
  }
  // headband shell around the cranium, tilted (higher at the back) + knot and tails
  function bandModel() {
    const m = Model();
    const nb = nrm([0, 1, 0.12]);
    m.adds.push({ bb: [-0.12, 1.66, -0.13, 0.12, 1.84, 0.13], k: 0, bones: {}, d(x, y, z) {
      const h = bodySDF(x, y, z);
      const shell = Math.max(h - 0.0065, -h - 0.004);
      const slab = Math.abs((y - 1.737) * nb[1] + z * nb[2]) - 0.0145;
      return smax(shell, slab, 0.004);
      return Math.max(shell, slab);
    } });
    // closed band, no knot / tails: it hugs the skull all the way round
    // opts.backCues (app-onb back view only): a knot at the back of the head + two short tails, so the back reads as a back
    if (C.backCues) {
      const zk = -0.113, yk = 1.737 - zk * 0.12;
      P(m, ellipsoid([0, yk, zk], [0.017, 0.0165, 0.013]), 0.004, {});
      for (const s of [1, -1]) P(m, ellipsoid([s * 0.014, yk + 0.002, zk - 0.002], [0.012, 0.0125, 0.009], rotZ(s * 0.5)), 0.006, {}); // loops
      // tails: flat ribbons hanging from the knot, splayed a little, one longer than the other
      const rotX = (a) => [[1, 0, 0], [0, Math.cos(a), Math.sin(a)], [0, -Math.sin(a), Math.cos(a)]];
      const tail = (s, len, ang) => {
        const R = rotZ(s * ang), T = rotX(0.28), ax = R.map((v) => [v[0], v[1] * T[1][1] + v[2] * T[2][1], v[1] * T[1][2] + v[2] * T[2][2]]);
        const dir = ax[1];
        P(m, ellipsoid([s * 0.006 - dir[0] * len, yk - 0.006 - dir[1] * len, zk - 0.006 - dir[2] * len], [0.012, len, 0.0055], ax), 0.006, {});
      };
      tail(1, 0.05, 0.3); tail(-1, 0.043, 0.5);
    }
    return m;
  }
  function wristbandModel() {
    const m = Model();
    const c = add(JP.wristL, mul(dirL, -0.028));
    P(m, cylinder(c, dirL, 0.0335, 0.016, 0.006), 0, {});
    return m;
  }

  // ---------------------------------------------------------------- build geometry
  function skinData(m, pos) {
    const n = pos.length / 3, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    const prims = m.adds.filter((e) => e.bones && Object.keys(e.bones).length);
    const s = 0.016;
    const acc = {};
    for (let v = 0; v < n; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      let dmin = 1e9; const ds = new Float32Array(prims.length);
      for (let i = 0; i < prims.length; i++) { ds[i] = bbDist(prims[i].bb, x, y, z) > 0.12 ? 1 : prims[i].d(x, y, z); dmin = Math.min(dmin, ds[i]); }
      for (const k in acc) delete acc[k];
      for (let i = 0; i < prims.length; i++) {
        const w = Math.exp(-(ds[i] - dmin) / s); if (w < 1e-3) continue;
        for (const b in prims[i].bones) acc[b] = (acc[b] || 0) + w * prims[i].bones[b];
      }
      const top = Object.entries(acc).sort((a, b) => b[1] - a[1]).slice(0, 4);
      let tot = 0; for (const t of top) tot += t[1];
      top.forEach((t, k) => { si[v * 4 + k] = JOINTS.indexOf(t[0]); sw[v * 4 + k] = t[1] / tot; });
    }
    return { si, sw };
  }
  // which muscle borders get an ink line (comic convention: undersides and separations, not every outline)
  function seamAllowed(a, b, x, y, z) {
    const t = (id) => id.replace(/[-0-9LR]+$/, '');
    const A = t(a), B = t(b), has = (p, q) => (A === p && B === q) || (A === q && B === p);
    if (has('pec', 'rib')) return y < 1.345 && Math.abs(x) < 0.15;
    if (has('pec', 'pec')) return y < 1.41;
    if (has('abs', 'rib')) return false;
    if (has('delt', 'bic') || has('delt', 'tri')) return z < -0.01;
    if (has('bic', 'tri')) return false;
    if (has('rib', 'lat')) return y < 1.33;
    if (has('rib', 'obl') || has('rib', 'erec') || has('rib', 'blade')) return false;
    if (has('neck', 'trap')) return false;
    return true;
  }
  function seamData(m, pos) {
    const n = pos.length / 3, out = new Float32Array(n).fill(1);
    const prims = m.adds.filter((e) => e.line);
    for (let v = 0; v < n; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      let d1 = 1e9, id1 = null, d2 = 1e9, id2 = null;
      const best = {};
      for (const e of prims) { if (bbDist(e.bb, x, y, z) > 0.03) continue; const d = e.d(x, y, z); if (best[e.line] === undefined || d < best[e.line]) best[e.line] = d; }
      for (const id in best) if (best[id] < d1) { d1 = best[id]; id1 = id; }
      for (const id in best) if (id !== id1 && best[id] < d2) { d2 = best[id]; id2 = id; }
      if (id1 === null || d2 > 1e8 || !seamAllowed(id1, id2, x, y, z)) continue;
      const taper = clampN((0.016 - d1) / 0.01, 0, 1);
      const sg = id1 < id2 ? -1 : 1;
      const dd = (d2 - d1) / Math.max(taper, 1e-3);
      out[v] = dd > 0.014 ? 1 : sg * dd;
    }
    return out;
  }
  function geomFrom(pg, cav) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pg.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(pg.nor, 3));
    g.setAttribute('rest', new THREE.BufferAttribute(pg.pos.slice(), 3));
    g.setAttribute('cav', new THREE.BufferAttribute(cav, 1));
    g.setAttribute('seam', new THREE.BufferAttribute(new Float32Array(pg.pos.length / 3).fill(1), 1));
    g.setIndex(new THREE.BufferAttribute(pg.idx, 1));
    return g;
  }
  const h = C.res;
  const pgBody = polygonize(body, [-0.69, 0.82, -0.19], [0.69, 1.86, 0.2], h);
  const gBody = geomFrom(pgBody, cavity(pgBody.f, pgBody.pos, pgBody.nor));
  gBody.setAttribute('seam', new THREE.BufferAttribute(seamData(body, pgBody.pos), 1));
  {
    const { si, sw } = skinData(body, pgBody.pos);
    // corrective weights: the outer pec / lat / armpit follows the shoulder partly (0.45 at the armpit), so
    // a high abduction (overhead stretch) stretches the side of the chest instead of creasing it
    const pos = pgBody.pos, n = pos.length / 3, armW = new Float32Array(n);
    const ss = (a, b, x) => { const t = clampN((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const iSh = { L: JOINTS.indexOf('shoulderL'), R: JOINTS.indexOf('shoulderR') }, iCh = JOINTS.indexOf('chest');
    const armIdx = new Set(['shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR'].map((j) => JOINTS.indexOf(j)));
    for (let v = 0; v < n; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1];
      let wArm = 0; for (let k = 0; k < 4; k++) if (armIdx.has(si[v * 4 + k])) wArm += sw[v * 4 + k];
      const ax = Math.abs(x);
      // fraction of the arm influence used only for the x-ray transparency of the limbs
      armW[v] = clampN(wArm * 1.4 - 0.25, 0, 1) * ss(0.16, 0.24, ax);
      const c = 0.45 * ss(0.085, 0.175, ax) * ss(1.2, 1.3, y) * (1 - ss(1.47, 1.53, y)) * (1 - wArm);
      if (c < 0.01 || ax > 0.25) continue;
      const sb = x > 0 ? iSh.L : iSh.R;
      // scale the existing (trunk) weights by (1-c), add c on the shoulder, keep the 4 strongest
      const m = new Map();
      for (let k = 0; k < 4; k++) if (sw[v * 4 + k] > 0) m.set(si[v * 4 + k], (m.get(si[v * 4 + k]) || 0) + sw[v * 4 + k] * (1 - c));
      m.set(sb, (m.get(sb) || 0) + c);
      const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      let t = 0; for (const e of top) t += e[1];
      for (let k = 0; k < 4; k++) { si[v * 4 + k] = top[k] ? top[k][0] : 0; sw[v * 4 + k] = top[k] ? top[k][1] / t : 0; }
      void iCh;
    }
    gBody.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); gBody.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    gBody.setAttribute('arm', new THREE.BufferAttribute(armW, 1));
  }
  const pgPants = polygonize(pants, [-0.27, 0.07, -0.2], [0.27, 1.06, 0.19], h);
  const gPants = geomFrom(pgPants, cavity(pgPants.f, pgPants.pos, pgPants.nor));
  { const { si, sw } = skinData(pants, pgPants.pos); gPants.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); gPants.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); }
  const shoeG = [1, -1].map((s) => { const m = shoeModel(s); const pg = polygonize(m, [s * 0.106 - 0.07, -0.01, -0.1], [s * 0.106 + 0.07, 0.15, 0.2], 0.0045); return geomFrom(pg, cavity(pg.f, pg.pos, pg.nor)); });
  const bandPG = polygonize(bandModel(), [-0.12, 1.64 - (C.backCues ? 16 : 0) * 0.0028, -0.15 - (C.backCues ? 8 : 0) * 0.0028], [0.12, 1.84, 0.13], 0.0028);
  const gBand = geomFrom(bandPG, new Float32Array(bandPG.pos.length / 3).fill(1));
  const wbPG = polygonize(wristbandModel(), sub(JP.wristL, [0.06, 0.06, 0.06]).map((v, i) => v + [0, 0.02, 0][i]), add(JP.wristL, [0.06, 0.08, 0.06]), 0.0028);
  const gWB = geomFrom(wbPG, new Float32Array(wbPG.pos.length / 3).fill(1));

  // ---------------------------------------------------------------- materials
  const col = (c) => new THREE.Color(c);
  const shades = (base, sh = [0.03, 0.06, -0.15], dp = [0.06, 0.1, -0.3], hi = [-0.02, -0.05, 0.13]) => {
    const b = col(base); const hsl = {}; b.getHSL(hsl);
    const mk = (o) => new THREE.Color().setHSL((hsl.h + o[0] + 1) % 1, clampN(hsl.s + o[1], 0, 1), clampN(hsl.l + o[2], 0, 1));
    return { base: b, shade: mk(sh), deep: mk(dp), hi: mk(hi) };
  };
  const SH_SKIN = shades(C.skin, [0.025, 0.05, -0.13], [0.05, 0.02, -0.27], [-0.03, 0.05, 0.14]);
  const SH_PANT = shades(C.pants, [0.0, 0.0, -0.07], [0.0, 0.0, -0.13], [0, 0, 0.06]);
  const SH_SHOE = { base: col('#F5F7FA'), shade: col('#C3CEDD'), deep: col('#8E9DB4'), hi: col('#FFFFFF') };
  const SH_BAND = shades(C.band, [0.02, 0.0, -0.12], [0.04, 0.0, -0.25], [0, 0, 0.12]);
  const REG = ['lowerBack', 'abs', 'glutes', 'neck', 'quads', 'hamstrings', 'calves', 'shoulders', 'chest', 'hipFlexors'];
  const shared = {
    uX: { value: 0 },
    uHfSide: { value: 0 },  // hipFlexors: 0 both sides, +1 left only (+x), -1 right only (-x)
    uHl: { value: new Array(REG.length).fill(0) },
    uHlC: { value: REG.map(() => col('#FF5A4E')) },
    uKey: { value: new THREE.Vector3(-0.5, 0.62, 0.62).normalize() },
    uRimDir: { value: new THREE.Vector3(0.86, 0.32, -0.4).normalize() },
    uRes: { value: new THREE.Vector2(1080, 1920) },
    uBack: { value: C.backCues ? 1 : 0 },  // opts.backCues: extra back-view ink (spine, shoulder blades, back pockets, heel tabs)
    cTab: { value: col(C.band) },
  };
  const VERT = /* glsl */`
    #include <common>
    #include <skinning_pars_vertex>
    attribute vec3 rest; attribute float cav; attribute float seam; attribute float arm;
    varying vec3 vN; varying vec3 vV; varying vec3 vR; varying float vCav; varying float vSeam; varying float vArm;
    void main() {
      #include <beginnormal_vertex>
      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
      vN = normalize(normalMatrix * objectNormal); vV = -mv.xyz; vR = rest; vCav = cav; vSeam = seam; vArm = arm;
      gl_Position = projectionMatrix * mv;
    }`;
  const FRAG = /* glsl */`
    uniform vec3 cBase, cShade, cDeep, cHi, cRim, cInk, cAlt;
    uniform vec3 uKey, uRimDir, cFloor; uniform float uX, uKind, uOpac, uHiAmt, uRimAmt, uXo, uCavInk, uArmFlat;
    uniform float uHl[10]; uniform vec3 uHlC[10]; uniform float uHfSide;
    varying vec3 vN; varying vec3 vV; varying vec3 vR; varying float vCav; varying float vSeam; varying float vArm;
    uniform float uSeamW; uniform float uBack; uniform vec3 cTab;
    float aas(float t, float v) { float w = max(fwidth(v) * 0.8, 1e-4); return smoothstep(t - w, t + w, v); }
    float bnd(float v, float a, float b, float s) { return smoothstep(a - s, a + s, v) * (1.0 - smoothstep(b - s, b + s, v)); }
    // ink stroke along a polyline-ish curve: distance d to the curve, half width w (in rest-space units), tapered by t in 0..1
    float stroke(float d, float w, float t) { float tp = sin(3.14159 * clamp(t, 0.0, 1.0)); return 1.0 - aas(w * (0.35 + 0.65 * tp), d); }
    float segD(vec2 p, vec2 a, vec2 b, out float t) { vec2 pa = p - a, ba = b - a; t = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * t); }
    float region(int i, vec3 p) {
      float ax = abs(p.x);
      if (i == 0) return bnd(p.y, 0.93, 1.25, 0.035) * (1.0 - smoothstep(0.12, 0.17, ax)) * smoothstep(0.01, -0.05, p.z);
      if (i == 1) return bnd(p.y, 1.0, 1.28, 0.02) * (1.0 - smoothstep(0.085, 0.115, ax)) * smoothstep(0.02, 0.05, p.z);
      if (i == 2) return bnd(p.y, 0.8, 0.99, 0.025) * (1.0 - smoothstep(0.15, 0.19, ax)) * smoothstep(-0.02, -0.06, p.z);
      if (i == 3) return bnd(p.y, 1.43, 1.62, 0.02) * (1.0 - smoothstep(0.11, 0.15, ax)) * (1.0 - smoothstep(1.56, 1.6, p.y) * smoothstep(0.0, 0.03, p.z));
      if (i == 4) return bnd(p.y, 0.53, 0.88, 0.03) * smoothstep(-0.01, 0.03, p.z) * smoothstep(0.0, 0.02, ax);
      if (i == 5) return bnd(p.y, 0.52, 0.85, 0.03) * smoothstep(0.0, -0.04, p.z) * smoothstep(0.0, 0.02, ax);
      if (i == 6) return bnd(p.y, 0.18, 0.46, 0.03) * smoothstep(0.0, -0.04, p.z) * smoothstep(0.0, 0.02, ax);
      if (i == 7) return 1.0 - smoothstep(0.05, 0.085, length(vec3(ax, p.y, p.z) - vec3(0.22, 1.43, -0.005)));
      if (i == 8) return bnd(p.y, 1.29, 1.46, 0.02) * (1.0 - smoothstep(0.14, 0.17, ax)) * smoothstep(0.03, 0.07, p.z);
      // hipFlexors: front of the hip, under the iliac spine, over the top of the thigh (iliopsoas + rectus femoris head)
      float sd = abs(uHfSide) < 0.5 ? 1.0 : smoothstep(-0.01, 0.02, p.x * uHfSide);
      return bnd(p.y, 0.79, 0.975, 0.025) * smoothstep(0.025, 0.05, ax) * (1.0 - smoothstep(0.15, 0.185, ax)) * smoothstep(0.015, 0.05, p.z) * sd;
    }
    void main() {
      vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
      vec3 V = normalize(vV), L = normalize(uKey);
      float cv = smoothstep(0.2, 0.95, vCav);
      float lit = (dot(N, L) * 0.5 + 0.5) * mix(0.7, 1.0, cv);
      vec3 base = cBase, shade = cShade, deep = cDeep, hi = cHi;
      float inkLine = 0.0, rib = 0.0, t;
      if (uKind < 0.5 && vArm < 0.5) { // skin, trunk only: illustrator ink (sternum, linea alba, V-line, serratus)
        float ax = abs(vR.x);
        float front = smoothstep(0.03, 0.06, vR.z);
        inkLine = max(inkLine, stroke(ax, 0.0021, (vR.y - 1.315) / 0.1) * front * bnd(vR.y, 1.315, 1.415, 0.004));
        inkLine = max(inkLine, stroke(ax, 0.0016, (vR.y - 1.04) / 0.24) * front * bnd(vR.y, 1.04, 1.28, 0.004) * 0.85);
        float d = segD(vec2(ax, vR.y), vec2(0.118, 1.112), vec2(0.066, 1.036), t);
        inkLine = max(inkLine, stroke(d, 0.0024, t) * smoothstep(0.0, 0.04, vR.z));
        for (int i = 0; i < 3; i++) {
          float fi = float(i);
          d = segD(vec2(ax, vR.y), vec2(0.122 + fi * 0.004, 1.262 - fi * 0.03), vec2(0.142 + fi * 0.002, 1.25 - fi * 0.03), t);
          inkLine = max(inkLine, stroke(d, 0.0019, t) * smoothstep(-0.03, 0.0, vR.z) * 0.9);
        }
        if (uBack > 0.5) { // back view: spine groove, shoulder-blade borders, nape
          float bk = smoothstep(-0.035, -0.06, vR.z);
          inkLine = max(inkLine, stroke(ax, 0.0019, (vR.y - 1.02) / 0.42) * bk * bnd(vR.y, 1.02, 1.44, 0.004));
          // shoulder blade: medial border curving into the lower angle (3 short segments, tapered at both ends)
          d = segD(vec2(ax, vR.y), vec2(0.044, 1.44), vec2(0.05, 1.37), t);
          inkLine = max(inkLine, stroke(d, 0.0022, t * 0.5) * bk);
          d = segD(vec2(ax, vR.y), vec2(0.05, 1.37), vec2(0.064, 1.325), t);
          inkLine = max(inkLine, stroke(d, 0.0024, 0.5) * bk);
          d = segD(vec2(ax, vR.y), vec2(0.064, 1.325), vec2(0.1, 1.315), t);
          inkLine = max(inkLine, stroke(d, 0.0022, 0.5 + t * 0.5) * bk);
          inkLine = max(inkLine, stroke(ax, 0.0014, (vR.y - 1.5) / 0.1) * smoothstep(-0.02, -0.045, vR.z) * bnd(vR.y, 1.5, 1.6, 0.004) * 0.8);
        }
      }
      if (uKind > 0.5 && uKind < 1.5) { // pants: waistband + cuff darker, seams, folds, pocket
        float wb = aas(0.99, vR.y); float cf = 1.0 - aas(0.152, vR.y);
        float alt = max(wb, cf);
        base = mix(base, cAlt, alt); shade = mix(shade, cAlt * 0.8, alt); deep = mix(deep, cAlt * 0.62, alt);
        inkLine = max(inkLine, 1.0 - aas(0.0028, abs(vR.y - 0.99)));
        inkLine = max(inkLine, (1.0 - aas(0.0025, abs(vR.y - 0.152))) * step(vR.y, 0.5));
        float side = abs(vR.x);
        float zc = vR.z - mix(-0.012, 0.002, smoothstep(0.15, 0.6, vR.y));
        inkLine = max(inkLine, (1.0 - aas(0.0022, abs(zc))) * step(0.13, side) * step(vR.y, 0.985) * step(0.152, vR.y));
        float lx = abs(vR.x) - 0.1, th = atan(vR.z + 0.005, lx);
        float f = 0.0;
        // folds above the cuff (bunching) and on the shin
        f = max(f, (1.0 - aas(0.0024, abs(vR.y - 0.205 - 0.012 * sin(3.0 * th)))) * bnd(th, -0.1, 2.5, 0.15));
        f = max(f, (1.0 - aas(0.002, abs(vR.y - 0.25 - 0.01 * sin(2.0 * th + 1.0)))) * bnd(th, 0.7, 2.1, 0.15));
        f = max(f, (1.0 - aas(0.0018, abs(vR.y - 0.178 - 0.008 * sin(4.0 * th + 0.5)))) * bnd(th, -2.6, -0.3, 0.15));
        f = max(f, (1.0 - aas(0.002, abs(vR.y - 0.33 - 0.02 * sin(th * 1.5)))) * bnd(th, -1.7, -0.4, 0.15));
        f = max(f, (1.0 - aas(0.0018, abs(vR.y - 0.3 - 0.03 * (th - 1.4)))) * bnd(th, 1.1, 1.9, 0.1));
        // knee bunching: a chevron and two short strokes on the front of the knee, a crease behind it
        f = max(f, (1.0 - aas(0.0022, abs(vR.y - 0.525 - 0.014 * abs(th - 1.55) * 2.5))) * bnd(th, 1.05, 2.05, 0.1));
        f = max(f, (1.0 - aas(0.0018, abs(vR.y - 0.475 + 0.02 * (th - 1.5)))) * bnd(th, 1.2, 1.85, 0.1));
        f = max(f, (1.0 - aas(0.0018, abs(vR.y - 0.585 - 0.03 * sin(th)))) * bnd(th, 0.95, 1.7, 0.12));
        f = max(f, (1.0 - aas(0.0022, abs(vR.y - 0.5 - 0.015 * cos(2.0 * th)))) * bnd(th, -2.4, -0.8, 0.15));
        // thigh: long diagonal fold from the outer hip towards the inner knee
        f = max(f, (1.0 - aas(0.0022, abs(vR.y - 0.84 + 0.12 * (th - 1.8)))) * bnd(th, 1.85, 2.75, 0.1) * step(vR.y, 0.9));
        f = max(f, (1.0 - aas(0.0019, abs(vR.y - 0.69 - 0.07 * (th - 0.9)))) * bnd(th, 0.55, 1.35, 0.1));
        inkLine = max(inkLine, f * step(0.152, vR.y) * step(vR.y, 0.95));
        // pocket seam (slanted, front of the hip) and the crease from the pocket towards the crotch
        float d = segD(vec2(side, vR.y), vec2(0.112, 0.986), vec2(0.152, 0.87), t);
        inkLine = max(inkLine, stroke(d, 0.0026, t * 0.8 + 0.1) * smoothstep(-0.01, 0.03, vR.z));
        d = segD(vec2(side, vR.y), vec2(0.092, 0.925), vec2(0.03, 0.85), t);
        inkLine = max(inkLine, stroke(d, 0.0024, t) * smoothstep(0.02, 0.06, vR.z));
        d = segD(vec2(side, vR.y), vec2(0.115, 0.85), vec2(0.06, 0.795), t);
        inkLine = max(inkLine, stroke(d, 0.002, t) * smoothstep(0.02, 0.06, vR.z) * 0.85);
        if (uBack > 0.5) { // back view: centre-back seam + two patch pockets on the seat
          float bk = smoothstep(-0.02, -0.05, vR.z);
          inkLine = max(inkLine, (1.0 - aas(0.0022, side)) * bk * bnd(vR.y, 0.83, 0.99, 0.004));
          vec2 pp = vec2(side, vR.y) - vec2(0.08, 0.905);
          vec2 pq = abs(pp) - vec2(0.034 + 0.05 * pp.y, 0.036) + 0.01;   // slightly tapered, rounded corners
          float pd = abs(length(max(pq, 0.0)) + min(max(pq.x, pq.y), 0.0) - 0.01);
          inkLine = max(inkLine, (1.0 - aas(0.0024, pd)) * bk);
          float pin = step(length(max(pq, 0.0)) + min(max(pq.x, pq.y), 0.0) - 0.01, 0.0) * bk;
          base = mix(base, base * 0.93, pin); shade = mix(shade, shade * 0.93, pin);
        }
        // knit ribbing on the cuff and the waistband
        float q = fract(th * 6.0), qd = min(q, 1.0 - q);
        rib = (1.0 - aas(0.14, qd)) * (1.0 - aas(0.152, vR.y)) * aas(0.1, vR.y);
        float q2 = fract(vR.x * 70.0), qd2 = min(q2, 1.0 - q2);
        rib = max(rib, (1.0 - aas(0.13, qd2)) * aas(0.996, vR.y) * (1.0 - aas(1.034, vR.y)) * 0.8);
      }
      if (uKind > 1.5 && uKind < 2.5) { // shoes: sole band + toe cap line
        float sole = 1.0 - aas(0.03, vR.y);
        base = mix(base, cAlt, sole); shade = mix(shade, cAlt * 0.85, sole);
        inkLine = max(inkLine, 1.0 - aas(0.0022, abs(vR.y - 0.03)));
        float dx = abs(vR.x) - 0.106;
        float up = step(0.036, vR.y);
        inkLine = max(inkLine, (1.0 - aas(0.002, abs(vR.z - 0.12 - 9.0 * dx * dx))) * up);
        inkLine = max(inkLine, (1.0 - aas(0.0018, abs(abs(dx) - 0.019))) * bnd(vR.z, -0.005, 0.105, 0.004) * step(0.062, vR.y));
        for (int i = 0; i < 4; i++) inkLine = max(inkLine, (1.0 - aas(0.0016, abs(vR.z - 0.012 - float(i) * 0.026))) * step(abs(dx), 0.019) * step(0.07, vR.y));
        inkLine = max(inkLine, (1.0 - aas(0.002, abs(vR.z + 0.035 - 0.25 * (vR.y - 0.04)))) * step(vR.z, -0.02) * up * step(abs(dx), 0.06));
        if (uBack > 0.5) { // back view: lime heel tab
          float tab = (1.0 - aas(0.011, abs(dx))) * bnd(vR.y, 0.055, 0.128, 0.002) * step(vR.z, -0.05);
          base = mix(base, cTab, tab); shade = mix(shade, cTab * 0.85, tab); deep = mix(deep, cTab * 0.7, tab); hi = mix(hi, cTab, tab);
          inkLine = max(inkLine, (1.0 - aas(0.0018, abs(abs(dx) - 0.011))) * bnd(vR.y, 0.055, 0.128, 0.002) * step(vR.z, -0.05));
        }
      }
      vec3 c = mix(deep, shade, aas(0.36, lit));
      c = mix(c, base, aas(0.585, lit));
      float spec = pow(max(dot(N, normalize(L + V)), 0.0), 10.0);
      c = mix(c, hi, aas(0.9, lit + spec * 0.1) * uHiAmt);
      float fr = 1.0 - clamp(dot(N, V), 0.0, 1.0);
      // thin rim: only the grazing band of the silhouette, on the side facing the rim light
      // (both the smooth and the geometric normal must be grazing: skinned normals of partly-weighted vertices
      // can tilt towards the rim light far from any silhouette)
      vec3 Ng = normalize(cross(dFdx(vV), dFdy(vV)));
      float frG = 1.0 - abs(dot(Ng, V));
      float rim = aas(0.86, min(fr, frG + 0.05)) * aas(0.3, dot(N, normalize(uRimDir)));
      c = mix(c, cRim, rim * uRimAmt);
      c = max(c, cFloor);                  // fabric never goes to a black hole (inseam reads as a fold)
      c = mix(c, c * 0.62, rib);
      float inkA = 1.0 - 0.75 * uX; // interior ink fades in x-ray (no dark lines across the spine)
      c = mix(c, cInk, max((1.0 - aas(0.1, vCav)) * uCavInk, inkLine) * 0.92 * inkA);
      c = mix(c, cInk, (1.0 - aas(uSeamW, abs(vSeam))) * 0.9 * inkA * (1.0 - smoothstep(0.88, 0.985, vCav)) * (1.0 - smoothstep(0.006, 0.02, fwidth(vSeam))));
      float a = uOpac;
      if (uX > 0.001) {
        vec3 xc = mix(mix(c, cBase, 0.5) * 1.05, vec3(0.82, 0.96, 1.0), smoothstep(0.55, 1.0, fr) * 0.8);
        c = mix(c, xc, uX * 0.8);
        a = mix(uOpac, clamp((0.3 + 0.5 * fr * fr) * uXo, 0.0, 1.0), uX);
        a *= mix(1.0, 0.5, clamp(max(vArm, uArmFlat), 0.0, 1.0) * uX); // limbs thinner than the trunk: they never hide the spine
      }
      float hw = 0.0; vec3 hc = vec3(0.0);
      for (int i = 0; i < 10; i++) { float w = region(i, vR) * uHl[i]; hw += w; hc += uHlC[i] * w; }
      if (hw > 0.001) {
        hc /= hw; hw = clamp(hw, 0.0, 1.0);
        float boost = 1.0 + 0.7 * uX;
        c = mix(c, hc * (0.8 + 0.6 * fr), hw * 0.82) + hc * hw * (0.3 + 0.7 * fr) * boost;
        a = max(a, hw * mix(0.85, 0.62, uX) * uOpac);
      }
      gl_FragColor = vec4(c, a);
      #include <colorspace_fragment>
    }`;
  const mats = [];
  function toon(sh, kind, alt, extra = {}) {
    const m = new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        cBase: { value: sh.base }, cShade: { value: sh.shade }, cDeep: { value: sh.deep }, cHi: { value: sh.hi },
        cRim: { value: col(extra.rimC || C.rim) }, cInk: { value: col(C.ink) }, cAlt: { value: col(alt || '#000') }, cFloor: { value: col(extra.floor || '#000000') },
        uCavInk: { value: extra.cav ?? 1 }, uArmFlat: { value: extra.armFlat ?? 0 },
        uKind: { value: kind }, uOpac: { value: 1 }, uXo: { value: extra.xo ?? 1 }, uSeamW: { value: extra.seam ?? 0.0022 }, uHiAmt: { value: extra.hi ?? 1 }, uRimAmt: { value: extra.rim ?? 0.9 },
      },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    });
    m.userData.xrayOpac = extra.xo ?? 1; mats.push(m); return m;
  }
  const OVERT = /* glsl */`
    #include <common>
    #include <skinning_pars_vertex>
    uniform float uPx; uniform vec2 uRes; attribute float arm; varying float vArmO;
    void main() {
      vArmO = arm;
      #include <beginnormal_vertex>
      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
      vec3 n = normalize(normalMatrix * objectNormal);
      gl_Position = projectionMatrix * mv;
      vec4 cn = projectionMatrix * vec4(n, 0.0);
      vec2 d = cn.xy * uRes; float l = length(d);
      d = l > 1e-6 ? d / l : vec2(0.0);
      gl_Position.xy += d * uPx * 2.0 / uRes * gl_Position.w;
      gl_Position.z += 0.0004 * gl_Position.w;
    }`;
  const outlineUniforms = { uPx: { value: C.outline }, uOp: { value: 1 } };
  const outlineMat = new THREE.ShaderMaterial({
    uniforms: { ...outlineUniforms, uRes: shared.uRes, uX: shared.uX, cInk: { value: col(C.ink) } },
    vertexShader: OVERT,
    fragmentShader: /* glsl */`uniform vec3 cInk; uniform float uOp, uX; varying float vArmO; void main(){ gl_FragColor = vec4(cInk, uOp * (1.0 - 0.85 * uX * clamp(vArmO, 0.0, 1.0)));
      #include <colorspace_fragment>
    }`,
    side: THREE.BackSide, transparent: true,
    stencilWrite: false, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc,
  });
  const thinOutlineMat = outlineMat.clone(); // for small accessories
  thinOutlineMat.uniforms.uPx = { value: C.outline * 0.6 };
  thinOutlineMat.uniforms.uRes = shared.uRes; thinOutlineMat.uniforms.uOp = outlineUniforms.uOp; thinOutlineMat.uniforms.uX = shared.uX;

  const mSkin = toon(SH_SKIN, 0, null, { xo: 1 });
  // fabric: no lime on the joggers (rim tinted cool/neutral), darkest step clamped, cavity ink only as a hint, very see-through in x-ray
  const mPants = toon(SH_PANT, 1, '#3A3E46', { hi: 0.0, rim: 0.32, rimC: '#8D9AB3', xo: 0.5, floor: '#2a2d35', cav: 0.22 });
  const mShoe = toon(SH_SHOE, 2, '#D9DFE8', { hi: 0.6, rim: 0.35, rimC: '#DCE6F7' });
  const mBand = toon(SH_BAND, 3, null, { hi: 0.8, rim: 0.3 });

  // ---------------------------------------------------------------- assemble skeleton + meshes
  const group = new THREE.Group(); group.name = 'RigB';
  const rootNode = new THREE.Object3D(); group.add(rootNode);
  const bones = {}, bindQ = {};
  for (const j of JOINTS) {
    const b = new THREE.Bone(); b.name = j; bones[j] = b;
    const p = PARENT[j];
    const pw = p ? JP[p] : [0, 0, 0], pq = p ? WQ[p] : new THREE.Quaternion();
    const inv = pq.clone().invert();
    const lp = new THREE.Vector3(...sub(JP[j], pw)).applyQuaternion(inv);
    b.position.copy(lp);
    bindQ[j] = inv.clone().multiply(WQ[j]);
    b.quaternion.copy(bindQ[j]);
    if (p) bones[p].add(b); else rootNode.add(b);
  }
  rootNode.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(JOINTS.map((j) => bones[j]));
  const skinned = (g, m, ro) => { const s = new THREE.SkinnedMesh(g, m); s.frustumCulled = false; s.renderOrder = ro; rootNode.add(s); s.bind(skeleton, new THREE.Matrix4()); return s; };
  const meshBody = skinned(gBody, mSkin, 1), meshPants = skinned(gPants, mPants, 1);
  const olBody = skinned(gBody, outlineMat, 2), olPants = skinned(gPants, outlineMat, 2);
  // x-ray depth pre-pass: only the nearest skin layer gets shaded (no triangle-order artefacts)
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true });
  const preBody = skinned(gBody, depthMat, 0.5), prePants = skinned(gPants, depthMat, 0.5);
  preBody.visible = prePants.visible = false;
  // rigid accessories: geometry moved into bone space
  const attach = (g, bone, m, ol, ro = 1) => {
    const gi = g.clone(); gi.applyMatrix4(bone.matrixWorld.clone().invert());
    const a = new THREE.Mesh(gi, m); a.renderOrder = ro; a.frustumCulled = false; bone.add(a);
    let o = null; if (ol) { o = new THREE.Mesh(gi, ol); o.renderOrder = 2; o.frustumCulled = false; bone.add(o); }
    return [a, o, gi];
  };
  const extraGeoms = [];
  const [shoeL, , gsl] = attach(shoeG[0], bones.ankleL, mShoe, outlineMat);
  const [shoeR, , gsr] = attach(shoeG[1], bones.ankleR, mShoe, outlineMat);
  const [, , gb] = attach(gBand, bones.head, mBand, thinOutlineMat);
  const [, , gw] = attach(gWB, bones.elbowL, mBand, thinOutlineMat);
  extraGeoms.push(gsl, gsr, gb, gw);
  void shoeL; void shoeR;

  // drawstrings (thin tubes on the waist front, hips bone)
  {
    const mk = (s) => {
      const pts = [[s * 0.014, 1.0, 0.112], [s * 0.019, 0.955, 0.118], [s * 0.016, 0.905, 0.115]].map((p) => new THREE.Vector3(...p));
      const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.0042, 8, false);
      const n = g.attributes.position.count;
      g.setAttribute('rest', new THREE.BufferAttribute(g.attributes.position.array.slice(), 3));
      g.setAttribute('cav', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
      g.setAttribute('seam', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
      return g;
    };
    for (const s of [1, -1]) { const [, , gg] = attach(mk(s), bones.hips, toon(SH_SHOE, 4, null, { hi: 0, rim: 0 }), thinOutlineMat); extraGeoms.push(gg); }
  }

  // ---------------------------------------------------------------- HANDS: sculpted, articulated mittens
  // Design (from A): 3 fingers fused in one mitten block (3 capsules smooth-unioned, so the knuckles still read),
  // a separate rounded index and a visible thumb ~40 deg off the palm. Two phalanx segments per finger group,
  // rigid pieces on pivots under the wrist bone -> curl (fist), point, relaxed are just pivot rotations.
  // Wrist-bone local frame: -y along the arm, +x*sx = back of the hand (lateral), +z = forward (thumb side).
  const handOutline = outlineMat.clone();
  handOutline.uniforms.uPx = { value: C.outline * 0.72 }; handOutline.uniforms.uRes = shared.uRes; handOutline.uniforms.uOp = outlineUniforms.uOp; handOutline.uniforms.uX = shared.uX;
  const HANDS = {};
  function handPiece(model, b0, b1, parent, res = 0.0015) {
    const pg = polygonize(model, b0, b1, res);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pg.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(pg.nor, 3));
    const n = pg.pos.length / 3;
    g.setAttribute('cav', new THREE.BufferAttribute(cavity(pg.f, pg.pos, pg.nor).map((v) => 0.55 + 0.45 * v), 1));
    g.setAttribute('seam', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    g.setAttribute('arm', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    g.setIndex(new THREE.BufferAttribute(pg.idx, 1));
    const m = new THREE.Mesh(g, mSkin); m.renderOrder = 1; m.frustumCulled = false; parent.add(m);
    const o = new THREE.Mesh(g, handOutline); o.renderOrder = 2; o.frustumCulled = false; parent.add(o);
    extraGeoms.push(g);
    return m;
  }
  const pivot = (parent, p) => { const o = new THREE.Object3D(); o.position.set(...p); parent.add(o); return o; };
  function buildHand(S) {
    const sx = S === 'L' ? 1 : -1, wr = bones['wrist' + S];
    const X = (v) => [v[0] * sx, v[1], v[2]];
    const H = (HANDS[S] = {});
    // palm: a slightly domed ellipsoid + the thenar pad that carries the thumb
    { const m = Model();
      P(m, ellipsoid(X([0.002, -0.054, 0.003]), [0.0185, 0.05, 0.04]), 0, {});
      P(m, ellipsoid(X([0.007, -0.06, -0.002]), [0.012, 0.042, 0.034]), 0.012, {});          // back of the hand dome
      P(m, ellipsoid(X([-0.005, -0.036, 0.026]), [0.0155, 0.026, 0.017]), 0.014, {});        // thenar pad
      P(m, ellipsoid(X([0.0, -0.016, 0.0]), [0.019, 0.02, 0.028]), 0.014, {});               // wrist root
      handPiece(m, [-0.04, -0.12, -0.06], [0.04, 0.02, 0.06], wr); }
    // fingers: knuckle pivot (k1) -> segment 1 -> pivot (k2) -> segment 2
    const fingerSeg = (zs, r, len, taper, lenAdj) => {
      const m = Model();
      zs.forEach((z, i) => P(m, roundCone([0, 0.006, z], [0, -(len + (lenAdj ? lenAdj[i] : 0)), z], r, r * taper), 0.0065, {}));
      return m;
    };
    const ZB = [-0.03, -0.0088, 0.0122], RB = 0.0112;   // mitten block: little, ring, middle
    const k1 = pivot(wr, X([0.001, -0.097, 0])), k2 = pivot(k1, [0, -0.041, 0]);
    handPiece(fingerSeg(ZB, RB, 0.041, 0.97, [-0.006, -0.001, 0]), [-0.03, -0.06, -0.06], [0.03, 0.03, 0.05], k1);
    handPiece(fingerSeg(ZB, RB * 0.97, 0.03, 0.85, [-0.007, -0.002, 0.0]), [-0.03, -0.05, -0.06], [0.03, 0.03, 0.05], k2);
    const i1 = pivot(wr, X([0.0, -0.096, 0.0335])), i2 = pivot(i1, [0, -0.039, 0]);
    handPiece(fingerSeg([0], 0.0118, 0.039, 0.97), [-0.03, -0.06, -0.03], [0.03, 0.03, 0.03], i1);
    handPiece(fingerSeg([0], 0.0114, 0.029, 0.84), [-0.03, -0.05, -0.03], [0.03, 0.03, 0.03], i2);
    // thumb: round cone 40 deg off the palm plane (towards +z), slightly towards the palm side
    const tp = pivot(wr, X([-0.004, -0.03, 0.031]));
    { const a = 40 * Math.PI / 180, d = nrm([-0.22 * sx, -Math.cos(a), Math.sin(a)]);
      const m = Model();
      P(m, roundCone([0, 0, 0], mul(d, 0.03), 0.0148, 0.0132), 0, {});
      const d2 = nrm(add(d, [-0.08 * sx, -0.25, -0.1]));
      P(m, roundCone(mul(d, 0.03), add(mul(d, 0.03), mul(d2, 0.026)), 0.0132, 0.0112), 0.006, {});
      handPiece(m, [-0.04, -0.07, -0.03], [0.04, 0.02, 0.07], tp); }
    Object.assign(H, { k1, k2, i1, i2, tp, sx });
  }
  buildHand('L'); buildHand('R');
  // hand pose: [curl of the mitten block, curl of the index, thumb fold], 0 = flat, 1 = fist
  const HAND0 = [0.24, 0.2, 0.12];
  function setHand(S, h) {
    const H = HANDS[S], sx = H.sx;
    const c = h ? h[0] ?? HAND0[0] : HAND0[0], ci = h ? h[1] ?? HAND0[1] : HAND0[1], ct = h ? h[2] ?? HAND0[2] : HAND0[2];
    H.k1.rotation.set(0, 0, -sx * c * 1.5); H.k2.rotation.set(0, 0, -sx * c * 1.75);
    H.i1.rotation.set(0, 0, -sx * ci * 1.45); H.i2.rotation.set(0, 0, -sx * ci * 1.7);
    H.tp.rotation.set(ct * 1.15, sx * ct * 0.1, -sx * ct * 0.3); // fist: the thumb folds across the curled fingers
  }

  // ---------------------------------------------------------------- eyes (projected on the face, head bone)
  function projectOnFace(x, y) {
    let z = 0.25;
    for (let i = 0; i < 80; i++) { const d = bodySDF(x, y, z); if (d < 1e-4) break; z -= Math.max(d, 1e-4); }
    return z;
  }
  function eyeGeom(s, grow, lift) {
    // narrow, slightly frowning almond: inner corner low, upper lid slanting down towards the nose
    const pts = [[0.012, -0.0045], [0.022, 0.0035], [0.038, 0.0085], [0.055, 0.0095], [0.064, 0.0055], [0.056, -0.0035], [0.04, -0.0075], [0.024, -0.0075]];
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const shp = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(cx + (x - cx) * grow[0], cy + (y - cy) * grow[1])));
    const g = new THREE.ShapeGeometry(shp, 6);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) * s, y = 1.689 + p.getY(i);
      const z = projectOnFace(x, y) + lift;
      p.setXYZ(i, x, y, z);
    }
    if (s < 0) g.index.array.reverse?.();
    g.computeVertexNormals();
    return g;
  }
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#FFFFFF', toneMapped: false, side: THREE.DoubleSide, transparent: true });
  const eyeInk = new THREE.MeshBasicMaterial({ color: C.ink, side: THREE.DoubleSide, transparent: true });
  const eyeGlow = new THREE.MeshBasicMaterial({ color: '#BDF1FF', toneMapped: false, side: THREE.DoubleSide, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending });
  const eyeMeshes = [];
  for (const s of [1, -1]) {
    for (const [m, grow, lift, ro] of [[eyeInk, [1.16, 1.75], 0.003, 3], [eyeMat, [1, 1], 0.0052, 4]]) {
      const g = eyeGeom(s, grow, lift); g.applyMatrix4(bones.head.matrixWorld.clone().invert());
      const e = new THREE.Mesh(g, m); e.renderOrder = ro; e.frustumCulled = false; bones.head.add(e); eyeMeshes.push(e); extraGeoms.push(g);
    }
    void eyeGlow;
  }

  // ---------------------------------------------------------------- eye glow: soft additive halo sprite on each eye (from C)
  let eyeGlowMat; const eyeGlowMats = [];
  {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g2 = cv.getContext('2d'); const gr = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(240,252,255,1)'); gr.addColorStop(0.3, 'rgba(190,236,255,0.45)'); gr.addColorStop(1, 'rgba(150,215,255,0)');
    g2.fillStyle = gr; g2.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    eyeGlowMat = new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 0.85, transparent: true });
    const inv = bones.head.matrixWorld.clone().invert();
    // one material per eye: the halo fades out when that eye turns away from the camera (no glow floating beside the head)
    const nLoc = new THREE.Vector3(), cPos = new THREE.Vector3(), sPos = new THREE.Vector3(), hq = new THREE.Quaternion();
    for (const s of [1, -1]) {
      const x = s * 0.04, y = 1.69, z = projectOnFace(x, y) + 0.002;
      const mat = eyeGlowMat.clone(); eyeGlowMats.push(mat);
      const sp = new THREE.Sprite(mat); sp.position.copy(new THREE.Vector3(x, y, z).applyMatrix4(inv));
      sp.scale.set(0.09, 0.05, 1); sp.renderOrder = 6; sp.frustumCulled = false; bones.head.add(sp);
      const nrmL = new THREE.Vector3(s * 0.45, 0.05, 0.89).normalize().applyQuaternion(bones.head.getWorldQuaternion(new THREE.Quaternion()).invert());
      sp.onBeforeRender = (r, sc, camera) => {
        bones.head.getWorldQuaternion(hq); nLoc.copy(nrmL).applyQuaternion(hq);
        sp.getWorldPosition(sPos); camera.getWorldPosition(cPos);
        const f = nLoc.dot(cPos.sub(sPos).normalize());
        const k = Math.min(1, Math.max(0, (f - 0.5) / 0.3));
        mat.opacity = eyeGlowMat.opacity * k * k * (3 - 2 * k);
      };
    }
  }

  // ---------------------------------------------------------------- X-ray skeleton (grafted from C): big vertebrae with bodies
  // + spinous/transverse processes, a real pelvis, femurs with heads; bright, slightly emissive bone with a dark-blue ink
  // rim and an additive halo; the lumbar vertebrae heat up with highlight('lowerBack').
  const BONE_VERT = `
    #include <common>
    varying vec3 vN; varying vec3 vV;
    void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV=-mv.xyz; gl_Position = projectionMatrix*mv; }`;
  const mkBoneMat = () => new THREE.ShaderMaterial({
    uniforms: { uOp: { value: 0 }, uHot: { value: 0 }, uCore: { value: 0.75 }, cHot: { value: col('#FF5A4E') } },
    vertexShader: BONE_VERT,
    fragmentShader: `uniform float uOp, uHot, uCore; uniform vec3 cHot; varying vec3 vN; varying vec3 vV;
      void main(){ vec3 N=normalize(vN), V=normalize(vV); float fr = 1.-clamp(dot(N,V),0.,1.);
      float l = dot(N, normalize(vec3(-0.4,0.6,0.7)))*0.5+0.5;
      vec3 c = mix(vec3(0.66,0.84,1.0), vec3(1.0), smoothstep(0.42,0.5,l));
      c = mix(c, vec3(0.55,0.85,1.0), smoothstep(0.55,0.95,fr) * 0.7);
      vec3 hot = mix(cHot * 1.1, vec3(1.0, 0.8, 0.72), smoothstep(0.5, 0.8, l) * 0.3);
      c = mix(c, hot, uHot * 0.92) + cHot * uHot * fr * 0.5;
      gl_FragColor = vec4(c, uOp * mix(uCore, 1.0, smoothstep(0.2, 0.75, fr)));
      #include <colorspace_fragment>
    }`,
    transparent: true, depthWrite: true,
  });
  const boneMat = mkBoneMat(), lumbarMat = mkBoneMat();
  const boneInk = new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 1.8 }, uRes: shared.uRes, cInk: { value: col('#123a6e') }, uOp: { value: 0 } },
    vertexShader: OVERT, fragmentShader: outlineMat.fragmentShader, side: THREE.BackSide, transparent: true,
  });
  const boneHalo = new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 9 }, uRes: shared.uRes, cInk: { value: col('#7FD0FF') }, uOp: { value: 0 } },
    vertexShader: OVERT, fragmentShader: outlineMat.fragmentShader, side: THREE.BackSide, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const lumbarHalo = new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 12 }, uRes: shared.uRes, cInk: { value: col('#7FD0FF') }, uOp: { value: 0 } },
    vertexShader: OVERT, fragmentShader: outlineMat.fragmentShader, side: THREE.BackSide, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const sdfGeom = (fn, bb, res) => {
    const m = Model(); m.adds.push({ bb, k: 0, bones: {}, d: fn });
    const pg = polygonize(m, [bb[0], bb[1], bb[2]], [bb[3], bb[4], bb[5]], res);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pg.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(pg.nor, 3)); g.setIndex(new THREE.BufferAttribute(pg.idx, 1));
    return g;
  };
  const rcD = (x, y, z, a, b, r1, r2) => roundCone(a, b, r1, r2).d(x, y, z);
  const elD = (x, y, z, c, r) => ellipsoid(c, r).d(x, y, z);
  const gVert = sdfGeom((x, y, z) => {
    let d; { const q = Math.hypot(x / 1.15, z - 0.006) - 0.015, w = Math.abs(y) - 0.0075; d = Math.min(Math.max(q, w), 0) + Math.hypot(Math.max(q, 0), Math.max(w, 0)) - 0.0035; }
    d = smin(d, rcD(x, y, z, [0, 0.002, -0.012], [0, -0.012, -0.036], 0.0062, 0.0042), 0.008);
    d = smin(d, rcD(x, y, z, [0, 0, -0.01], [0.027, 0.002, -0.016], 0.0048, 0.0035), 0.008);
    d = smin(d, rcD(x, y, z, [0, 0, -0.01], [-0.027, 0.002, -0.016], 0.0048, 0.0035), 0.008);
    return d;
  }, [-0.05, -0.03, -0.07, 0.05, 0.03, 0.04], 0.0015);
  const gPelvis = sdfGeom((x0, y0, z0) => {
    const S = 1.25, x = x0 / S, y = (y0 - 0.985) / S, z = z0 / S, ax = Math.abs(x);
    const c = Math.cos(0.75), sn = Math.sin(0.75);
    const xx = (ax - 0.07) * c - (z + 0.015) * sn, zz = (ax - 0.07) * sn + (z + 0.015) * c, yy = y - 0.005;
    let d = Math.max(elD(xx, yy, zz, [0, 0, 0], [0.064, 0.06, 0.013]), -yy - 0.045);
    d = smin(d, rcD(x, y, z, [0, 0.03, -0.055], [0, -0.075, -0.07], 0.028, 0.008), 0.02);
    d = smin(d, elD(ax, y, z, [0.07, -0.05, 0.0], [0.026, 0.026, 0.026]), 0.02);
    const ring = Math.abs(elD(x, y, z, [0, -0.075, 0.015], [0.075, 0.035, 0.05])) - 0.007;
    d = smin(d, Math.max(ring, Math.abs(y + 0.075) - 0.02), 0.015);
    return d * S;
  }, [-0.25, 0.78, -0.18, 0.25, 1.11, 0.13], 0.0026);
  gPelvis.applyMatrix4(bones.hips.matrixWorld.clone().invert());
  const femurG = (s) => {
    const hp = JP[s > 0 ? 'hipL' : 'hipR'];
    const n1 = add(hp, [s * 0.04, -0.035, 0]), kn = add(hp, [s * 0.012, -0.39, 0.006]);
    const g = sdfGeom((x, y, z) => {
      let d = elD(x, y, z, hp, [0.025, 0.025, 0.025]);
      d = smin(d, rcD(x, y, z, hp, n1, 0.015, 0.018), 0.012);
      d = smin(d, rcD(x, y, z, n1, kn, 0.0175, 0.0125), 0.02);
      d = smin(d, elD(x, y, z, add(kn, [0, -0.012, 0]), [0.03, 0.02, 0.026]), 0.02);
      return d;
    }, [hp[0] - 0.08, hp[1] - 0.45, -0.07, hp[0] + 0.09, hp[1] + 0.04, 0.07], 0.0026);
    g.applyMatrix4(bones[s > 0 ? 'hipL' : 'hipR'].matrixWorld.clone().invert());
    return g;
  };
  const boneMeshes = [];
  const boneMesh = (g, parent, mat = boneMat, halo = boneHalo) => {
    const grp = new THREE.Group(); parent.add(grp);
    const m = new THREE.Mesh(g, mat); m.renderOrder = 0; m.frustumCulled = false;
    const h = new THREE.Mesh(g, boneInk); h.renderOrder = 0.1; h.frustumCulled = false;
    const gl = new THREE.Mesh(g, halo); gl.renderOrder = 0.2; gl.frustumCulled = false;
    grp.add(m, h, gl); grp.visible = false; boneMeshes.push(grp); return grp;
  };
  const spineGroup = new THREE.Group(); rootNode.add(spineGroup); spineGroup.visible = false;
  const NV = 24, vertebrae = [];
  for (let i = 0; i < NV; i++) {
    const lumbar = i >= NV - 5;
    const v = boneMesh(gVert, spineGroup, lumbar ? lumbarMat : boneMat, lumbar ? lumbarHalo : boneHalo); v.visible = true;
    // i=0 top (cervical, small) .. i=NV-1 bottom (lumbar, big)
    const u = i / (NV - 1);
    v.userData.sc = u < 0.3 ? 0.78 + u * 0.5 : u < 0.78 ? 0.95 + (u - 0.3) * 0.35 : 1.12 + (u - 0.78) * 0.9;
    vertebrae.push(v);
  }
  // the pelvis is a big flat shell: more see-through in the middle so it reads as x-ray, not as a white disc
  const pelvisMat = mkBoneMat(); pelvisMat.uniforms.uCore.value = 0.42;
  const pelvis = boneMesh(gPelvis, bones.hips, pelvisMat);
  const femurs = [boneMesh(femurG(1), bones.hipL), boneMesh(femurG(-1), bones.hipR)];
  const totSc = vertebrae.reduce((a, v) => a + v.userData.sc, 0);
  // spine control points in bone-local space (bind frames are axis aligned for the trunk)
  const SPC = [['hips', [0, -0.03, -0.055]], ['hips', [0, 0.04, -0.05]], ['spine', [0, 0.0, -0.045]], ['spine', [0, 0.09, -0.052]], ['chest', [0, 0.03, -0.06]], ['chest', [0, 0.12, -0.064]], ['chest', [0, 0.2, -0.05]], ['neck', [0, 0.02, -0.032]], ['neck', [0, 0.1, -0.022]], ['head', [0, 0.02, -0.015]]];
  const tmpM = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
  const lumbarGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: eyeGlowMat.map, color: '#FF5A4E', blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true, opacity: 0 }));
  lumbarGlow.position.set(0, -0.01, -0.07); lumbarGlow.scale.set(0.32, 0.36, 1); lumbarGlow.renderOrder = 3; lumbarGlow.frustumCulled = false; bones.spine.add(lumbarGlow);
  function updateSpine() {
    rootNode.updateMatrixWorld(true);
    const inv = tmpM.copy(rootNode.matrixWorld).invert();
    const pts = SPC.map(([b, o]) => new THREE.Vector3(...o).applyMatrix4(bones[b].matrixWorld).applyMatrix4(inv));
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    let acc = 0;
    for (let i = 0; i < NV; i++) {
      const v = vertebrae[i], sc = v.userData.sc;
      const u = 0.03 + 0.92 * (1 - (acc + sc * 0.5) / totSc); acc += sc;
      const p = curve.getPointAt(u), t = curve.getTangentAt(u);
      v.position.copy(p); v.quaternion.setFromUnitVectors(up, t); v.scale.setScalar(sc);
    }
  }

  // ---------------------------------------------------------------- pose API
  const eul = new THREE.Euler(), qq = new THREE.Quaternion();
  let curRoot = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
  function setPose(pose = {}) {
    for (const j of JOINTS) {
      const v = pose[j] || [0, 0, 0], o = OFFSET[j] || [0, 0, 0];
      eul.set(v[0] || 0, v[1] || 0, v[2] || 0, 'XYZ');
      bones[j].quaternion.copy(bindQ[j]).multiply(qq.setFromEuler(eul));
      eul.set(o[0], o[1], o[2], 'XYZ');
      bones[j].quaternion.multiply(qq.setFromEuler(eul));
    }
    setHand('L', pose.handL); setHand('R', pose.handR);
    const bl = pose.belly || 1; // belly bulge: lower trunk scaled along the body's local z, legs / chest counter-scaled
    bones.hips.scale.set(1, 1, bl); bones.hipL.scale.set(1, 1, 1 / bl); bones.hipR.scale.set(1, 1, 1 / bl);
    bones.spine.scale.set(1, 1, 1); bones.chest.scale.set(1, 1, 1 / bl);
    const r = pose.root || {};
    curRoot = { x: r.x || 0, y: r.y || 0, z: r.z || 0, rx: r.rx || 0, ry: r.ry || 0, rz: r.rz || 0 };
    rootNode.position.set(curRoot.x, curRoot.y, curRoot.z);
    rootNode.rotation.set(curRoot.rx, curRoot.ry, curRoot.rz);
    group.updateMatrixWorld(true);
    if (spineGroup.visible) updateSpine();
  }
  // per-joint quaternion slerp (no Euler flips on big rotations, e.g. armsCrossed -> overheadStretch);
  // the result is still Euler XYZ arrays, so poses stay plain data
  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), ea = new THREE.Euler(), eb = new THREE.Euler();
  function lerpPose(a = {}, b = {}, k = 0) {
    const out = {};
    for (const j of JOINTS) {
      if (!a[j] && !b[j]) continue;
      const va = a[j] || [0, 0, 0], vb = b[j] || [0, 0, 0];
      qa.setFromEuler(ea.set(va[0] || 0, va[1] || 0, va[2] || 0, 'XYZ'));
      qb.setFromEuler(eb.set(vb[0] || 0, vb[1] || 0, vb[2] || 0, 'XYZ'));
      qa.slerp(qb, k); ea.setFromQuaternion(qa, 'XYZ');
      out[j] = [ea.x, ea.y, ea.z];
    }
    if (a.belly || b.belly) out.belly = (a.belly || 1) + ((b.belly || 1) - (a.belly || 1)) * k;
    const ra = a.root || {}, rb = b.root || {};
    out.root = {}; for (const key of ['x', 'y', 'z', 'rx', 'ry', 'rz']) out.root[key] = (ra[key] || 0) + ((rb[key] || 0) - (ra[key] || 0)) * k;
    for (const h of ['handL', 'handR']) { const x = a[h] || HAND0, y = b[h] || HAND0; out[h] = [0, 1, 2].map((i) => (x[i] ?? HAND0[i]) + ((y[i] ?? HAND0[i]) - (x[i] ?? HAND0[i])) * k); }
    return out;
  }
  // ground (from A): keeps the lowest sole on the floor for every pose; keepZ keeps the feet where they stand
  const SOLE = [new THREE.Vector3(0, -0.095, 0.03), new THREE.Vector3(0, -0.095, -0.05), new THREE.Vector3(0, -0.095, 0.15)];
  function ground(pose, keepZ = true) {
    const p = { ...pose, root: { ...(pose.root || {}), x: 0, y: 0, z: 0 } };
    setPose({}); const ank0 = bones.ankleL.getWorldPosition(new THREE.Vector3()).add(bones.ankleR.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    let y0 = 1e9; for (const b of [bones.ankleL, bones.ankleR]) for (const s of SOLE) y0 = Math.min(y0, s.clone().applyMatrix4(b.matrixWorld).y);
    setPose(p);
    let y1 = 1e9; for (const b of [bones.ankleL, bones.ankleR]) for (const s of SOLE) y1 = Math.min(y1, s.clone().applyMatrix4(b.matrixWorld).y);
    const ank = bones.ankleL.getWorldPosition(new THREE.Vector3()).add(bones.ankleR.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    p.root.y = (pose.root?.y || 0) + y0 - y1; p.root.z = keepZ ? ank0.z - ank.z : (pose.root?.z || 0);
    setPose({});
    return p;
  }
  // ---------------------------------------------------------------- contact sampler + floor grounding (floor / seat / wall poses)
  // A sparse set of rest-space surface samples (body, pants, shoes, hand points) skinned on the CPU: per joint we get the
  // lowest y and the smallest z of the posed surface, in group space. ground() above only knows the soles; groundPose()
  // puts whatever is lowest (back, glutes, knee, shin...) on the floor, or the glutes on a seat, or the back on a wall.
  const SEAT_H = 0.46;          // chair seat height (createChair in props.js uses the same)
  const SEAT_BACK = -0.19;      // sit: glutes/back touch the backrest at this z (chair centred on the origin)
  const WALL_Z = -0.17;         // wallStand / wallHand: wall plane (facing +z) at this z
  const LYING_Z = 0.9;          // lying poses: root.z that centres the body on z = 0 (head at -z)
  const UPWALL_Z = 0.5;         // reel 02, legs up the wall: wall plane at +z (facing -z, i.e. createWall rotated by PI)
  const SAMP = (() => {
    const P0 = [], SI = [], SW = [];
    const skinnedS = (g, step) => {
      const p = g.attributes.position.array, I = g.attributes.skinIndex.array, W = g.attributes.skinWeight.array;
      for (let v = 0; v < p.length / 3; v += step) { P0.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]); for (let k = 0; k < 4; k++) { SI.push(I[v * 4 + k]); SW.push(W[v * 4 + k]); } }
    };
    const rigidS = (pts, j) => { const b = JOINTS.indexOf(j); for (let v = 0; v < pts.length; v += 3) { P0.push(pts[v], pts[v + 1], pts[v + 2]); SI.push(b, 0, 0, 0); SW.push(1, 0, 0, 0); } };
    skinnedS(gBody, 4); skinnedS(gPants, 3);
    const shoeStep = (g) => { const p = g.attributes.position.array, o = []; for (let v = 0; v < p.length / 3; v += 3) o.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]); return o; };
    rigidS(shoeStep(shoeG[0]), 'ankleL'); rigidS(shoeStep(shoeG[1]), 'ankleR');
    for (const S of ['L', 'R']) { // hand: a small cloud along the mitten (palm + fingers, ~4 cm thick)
      const W = JP['wrist' + S], d = S === 'L' ? dirL : dirR, pts = [];
      for (const t of [0.02, 0.06, 0.1, 0.14]) for (const dz of [-0.03, 0.03]) for (const dx of [-0.02, 0.02]) pts.push(...comb(W, 1, d, t, [0, 0, 1], dz, [1, 0, 0], dx));
      rigidS(pts, 'wrist' + S);
    }
    const n = P0.length / 3, tag = new Uint8Array(n);
    for (let v = 0; v < n; v++) { let b = 0; for (let k = 1; k < 4; k++) if (SW[v * 4 + k] > SW[v * 4 + b]) b = k; tag[v] = SI[v * 4 + b]; }
    return { n, p: new Float32Array(P0), si: new Uint8Array(SI), sw: new Float32Array(SW), tag };
  })();
  const _SY = new Float32Array(SAMP.n), _SZ = new Float32Array(SAMP.n);
  // lowest y of the samples of joints js whose z is below zMax (valid right after measureNow)
  const lowWhere = (js, zMax) => { const set = js.map((j) => JOINTS.indexOf(j)); let mn = 1e9; for (let v = 0; v < SAMP.n; v++) if (_SZ[v] < zMax && set.includes(SAMP.tag[v]) && _SY[v] < mn) mn = _SY[v]; return mn; };
  const _gi = new THREE.Matrix4(), _bm = new THREE.Matrix4(), _E = new Float32Array(JOINTS.length * 16);
  // after setPose: { y: {joint: lowest y}, z: {joint: smallest z}, zMax: {joint: largest z}, minY }
  function measureNow() {
    group.updateMatrixWorld(true);
    _gi.copy(group.matrixWorld).invert();
    for (let i = 0; i < JOINTS.length; i++) { _bm.multiplyMatrices(_gi, bones[JOINTS[i]].matrixWorld).multiply(skeleton.boneInverses[i]); _E.set(_bm.elements, i * 16); }
    const nj = JOINTS.length; const Y = new Float32Array(nj).fill(1e9), Z = new Float32Array(nj).fill(1e9), ZM = new Float32Array(nj).fill(-1e9);
    const { n, p, si, sw, tag } = SAMP;
    for (let v = 0; v < n; v++) {
      const x = p[v * 3], yy = p[v * 3 + 1], z = p[v * 3 + 2];
      let y1 = 0, z1 = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw[v * 4 + k]; if (w <= 0) continue;
        const o = si[v * 4 + k] * 16;
        y1 += w * (_E[o + 1] * x + _E[o + 5] * yy + _E[o + 9] * z + _E[o + 13]);
        z1 += w * (_E[o + 2] * x + _E[o + 6] * yy + _E[o + 10] * z + _E[o + 14]);
      }
      _SY[v] = y1; _SZ[v] = z1;
      const t = tag[v];
      if (y1 < Y[t]) Y[t] = y1; if (z1 < Z[t]) Z[t] = z1; if (z1 > ZM[t]) ZM[t] = z1;
    }
    const y = {}, z = {}, zMax = {}; let minY = 1e9;
    JOINTS.forEach((j, i) => { y[j] = Y[i]; z[j] = Z[i]; zMax[j] = ZM[i]; minY = Math.min(minY, Y[i]); });
    return { y, z, zMax, minY };
  }
  const measureAt = (pose) => { setPose(pose); return measureNow(); };
  const lowOf = (m, js, key = 'y') => Math.min(...js.map((j) => m[key][j]));
  const J_SEAT = ['hips', 'hipL', 'hipR'], J_TRUNK = ['hips', 'spine', 'chest', 'neck', 'head'], J_FEET = ['ankleL', 'ankleR'];
  // groundPose(pose, opts): returns a copy of pose whose root puts the lowest surface point on y = opts.floor (default 0);
  //   opts.seat = y  -> instead the glutes / backs of the thighs rest at that height (sit);
  //   opts.back = z  -> also slides along z so the glutes / back touch z (backrest);
  //   opts.wall = z  -> slides along z so the back-most point of the trunk (glutes, shoulder blades, head) is at z.
  // x / z / rotations of pose.root are kept. Leaves the rig in its rest pose (call setPose afterwards).
  function groundPose(pose = {}, o = {}) {
    const p = { ...pose, root: { ...(pose.root || {}), y: 0 } };
    const m = measureAt(p);
    // seat: only the part of the glutes / thighs over the seat (depth opts.depth from the back-most point) counts
    const zb = lowOf(m, [...J_SEAT, 'spine', 'chest'], 'z');
    p.root.y = o.seat != null ? o.seat - lowWhere(J_SEAT, zb + (o.depth || 0.4)) : (o.floor || 0) - m.minY;
    if (o.back != null) p.root.z = (p.root.z || 0) + o.back - zb;
    if (o.wall != null) p.root.z = (p.root.z || 0) + o.wall - lowOf(m, [...J_TRUNK, 'hipL', 'hipR'], 'z');
    // (reel 02) opts.wallUp = z -> wall IN FRONT (at +z, facing -z): slides along z so the front-most point of the whole
    // body (heels / calves / glutes / soles) is at z. Used by the legs-up-the-wall poses (wall at UPWALL_Z).
    if (o.wallUp != null) p.root.z = (p.root.z || 0) + o.wallUp - Math.max(...JOINTS.map((j) => m.zMax[j]));
    setPose({});
    return p;
  }
  // lowest point per joint for any pose (debug / scene logic: e.g. where the feet are)
  function measure(pose) { const m = measureAt(pose); setPose({}); return m; }
  const bisect = (f, lo, hi, it = 20) => {
    let flo = f(lo);
    for (let i = 0; i < it; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else hi = mid; }
    return (lo + hi) / 2;
  };

  const mirrorArm = (v) => [v[0], -v[1], -v[2]];
  const FIST = [1, 1, 1];
  const POSES = {};
  POSES.idle = ground({
    spine: [0.02, 0, 0], chest: [-0.03, 0, 0], neck: [0.04, 0, 0], head: [-0.03, 0, 0],
    shoulderL: [0.04, 0, 0.0], shoulderR: [0.04, 0, 0.0], elbowL: [-0.1, 0, 0], elbowR: [-0.1, 0, 0],
    wristL: [0, 0, 0], wristR: [0, 0, 0], hipL: [0, 0, 0.02], hipR: [0, 0, -0.02],
    handL: [0.3, 0.24, 0.15], handR: [0.34, 0.26, 0.18],
  });
  POSES.armsCrossed = ground({
    chest: [-0.04, 0, 0], neck: [0.05, 0, 0], head: [-0.06, 0, 0],
    shoulderL: [-0.56, -1.37, -0.37], elbowL: [-1.47, 0, 0], wristL: [0.0, 0.3, -0.1],
    shoulderR: mirrorArm([-0.58, -1.42, -0.48]), elbowR: [-1.42, 0, 0], wristR: mirrorArm([0.0, 0.3, -0.1]),
    hipL: [0, 0, 0.03], hipR: [0, 0, -0.03],
    handL: [0.85, 0.8, 0.7], handR: [0.85, 0.8, 0.7],
  });
  POSES.squat = ground({
    hips: [0.42, 0, 0], spine: [0.12, 0, 0], chest: [0.02, 0, 0], neck: [-0.22, 0, 0], head: [-0.22, 0, 0],
    shoulderL: [-2.05, 0, -0.14], shoulderR: mirrorArm([-2.05, 0, -0.14]), elbowL: [0.14, 0, 0], elbowR: [0.14, 0, 0], wristL: [0.1, 0, 0], wristR: [0.1, 0, 0],
    hipL: [-1.62, 0, 0.2], hipR: [-1.62, 0, -0.2], kneeL: [1.78, 0, 0], kneeR: [1.78, 0, 0], ankleL: [-0.58, 0, -0.17], ankleR: [-0.58, 0, 0.17],
    handL: FIST, handR: FIST,
  });
  POSES.overheadStretch = ground({
    spine: [-0.04, 0, 0], chest: [-0.08, 0, 0], neck: [0.0, 0, 0], head: [-0.12, 0, 0],
    shoulderL: [-0.12, 0, 2.86], shoulderR: mirrorArm([-0.12, 0, 2.86]), elbowL: [-0.08, 0, 0.78], elbowR: mirrorArm([-0.08, 0, 0.78]), wristL: [0, 0.0, -0.35], wristR: mirrorArm([0, 0.0, -0.35]),
    hipL: [0, 0, 0.05], hipR: [0, 0, -0.05],
    handL: [0.55, 0.5, 0.45], handR: [0.55, 0.5, 0.45],
  });
  POSES.pointing = ground({
    spine: [0.0, -0.08, 0], chest: [0.0, -0.1, 0], neck: [0.02, 0.08, 0], head: [-0.05, 0.08, 0],
    shoulderR: mirrorArm([-1.45, 0.1, -0.22]), elbowR: [-0.18, 0, 0], wristR: [0.0, 0, 0],
    shoulderL: [0.05, 0, 0.0], elbowL: [-0.12, 0, 0],
    hipL: [0, 0, 0.04], hipR: [0, 0, -0.04],
    handL: [0.32, 0.26, 0.15], handR: [1, 0, 0.9],
  });
  // gym pose: both arms out to the side, elbows bent, fists up
  POSES.doubleBiceps = ground({
    chest: [-0.1, 0, 0], neck: [0.02, 0, 0], head: [-0.05, 0, 0],
    shoulderL: [-1.57, 0, 1.55], elbowL: [-2.15, 0, 0], wristL: [-0.3, 0, 0],
    shoulderR: mirrorArm([-1.57, 0, 1.55]), elbowR: [-2.15, 0, 0], wristR: mirrorArm([-0.3, 0, 0]),
    hipL: [0, 0, 0.06], hipR: [0, 0, -0.06],
    handL: FIST, handR: FIST,
  });

  // ---------------------------------------------------------------- reel poses: posture, chair, wall, floor exercises
  // Standing: pelvis tilted forward (~16 deg anterior tilt), lumbar lordosis, belly forward, shoulders a little back.
  // The legs counter-rotate so the thighs stay vertical and the soles flat (hips + hip + knee + ankle = 0).
  const TILT = 0.4;
  const tiltedBase = {
    hips: [TILT, 0, 0], spine: [-0.5, 0, 0], chest: [-0.05, 0, 0], neck: [0.1, 0, 0], head: [0.04, 0, 0], belly: 1.18,
    shoulderL: [0.32, 0, 0.04], shoulderR: [0.32, 0, -0.04], elbowL: [-0.16, 0, 0], elbowR: [-0.16, 0, 0],
    hipL: [-TILT - 0.02, 0, 0.02], hipR: [-TILT - 0.02, 0, -0.02], kneeL: [0.06, 0, 0], kneeR: [0.06, 0, 0], ankleL: [-0.04, 0, 0], ankleR: [-0.04, 0, 0],
    handL: [0.3, 0.24, 0.15], handR: [0.34, 0.26, 0.18],
  };
  POSES.tilted = ground(tiltedBase);
  POSES.neutral = ground({
    belly: 0.95,
    hips: [-0.06, 0, 0], spine: [0.05, 0, 0], chest: [-0.01, 0, 0], neck: [0.03, 0, 0], head: [-0.02, 0, 0],
    shoulderL: [0.02, 0, 0.0], shoulderR: [0.02, 0, 0.0], elbowL: [-0.1, 0, 0], elbowR: [-0.1, 0, 0],
    hipL: [0.06, 0, 0.02], hipR: [0.06, 0, -0.02],
    handL: [0.3, 0.24, 0.15], handR: [0.34, 0.26, 0.18],
  });
  // Back against a wall at z = WALL_Z (behind Rig): same tilted pelvis, so a gap opens between waist and wall.
  // trunk extended so butt + shoulder blades touch the wall and the lumbar arch leaves a ~9 cm gap (hand fits)
  const [WB_BELLY, WB_T, WB_S, WB_C] = [1.0, 0.4, -0.6, -0.05];
  const wallBase = { ...tiltedBase, belly: WB_BELLY, hips: [WB_T, 0, 0], hipL: [-WB_T - 0.02, 0, 0.02], hipR: [-WB_T - 0.02, 0, -0.02], spine: [WB_S, 0, 0], chest: [WB_C, 0, 0], neck: [0.2, 0, 0], head: [0.3, 0, 0], shoulderL: [0.16, 0, 0.02], shoulderR: [0.16, 0, -0.02] };
  const wallFix = (p) => p; // hook for a manual z nudge (not needed: glutes, shoulder blades and head touch)
  POSES.wallStand = wallFix(groundPose(ground(wallBase), { wall: WALL_Z }));
  // Right hand slid behind the lower back, palm against the wall side (internal rotation + extension + elbow bend)
  POSES.wallHand = wallFix(groundPose(ground({
    ...wallBase,
    // solved numerically for the left arm, used mirrored on the RIGHT arm (far side from the profile camera, so the near
    // arm does not hide the gap): elbow out and back, palm flat on the lumbar, fingers in the gap pointing at the camera
    shoulderR: mirrorArm([-1.093, 4.063, -1.65]), elbowR: [-1.632, 0, 0], wristR: mirrorArm([-0.52, -0.89, 0]),
    handR: [0.05, 0.05, 0.05],
  }), { wall: WALL_Z }));
  // Sitting on a chair (seat at SEAT_H, chair centred on the origin, backrest behind at z ~ -0.21).
  // The thigh angle is solved so the soles land on the floor with the shins vertical.
  {
    const mk = (a) => ({
      spine: [0.04, 0, 0], chest: [0.02, 0, 0], neck: [0.04, 0, 0], head: [-0.04, 0, 0],
      shoulderL: [-0.12, 0, 0.06], shoulderR: mirrorArm([-0.12, 0, 0.06]), elbowL: [-0.7, 0, 0], elbowR: [-0.7, 0, 0], wristL: [0.1, 0, 0], wristR: [0.1, 0, 0],
      hipL: [-a, 0, 0.06], hipR: [-a, 0, -0.06], kneeL: [a, 0, 0], kneeR: [a, 0, 0],
      handL: [0.35, 0.3, 0.2], handR: [0.35, 0.3, 0.2],
    });
    const a = bisect((x) => { const g = groundPose(mk(x), { seat: SEAT_H }); return lowOf(measureAt(g), J_FEET); }, 1.2, 1.75);
    POSES.sit = groundPose(mk(a), { seat: SEAT_H, back: SEAT_BACK });
  }
  // ---- lying on the back: root.rx = -90 deg (head towards -z, chest up), body centred on z = 0
  const LY = -Math.PI / 2;
  // arms along the body, resting on the floor: shoulder extension solved so the arms touch the floor plane
  const armsDown = (p, floorJ) => {
    const f = (s) => { const q = { ...p, shoulderL: [s, 0, 0.1], shoulderR: mirrorArm([s, 0, 0.1]) }; const m = measureAt(q); return lowOf(m, ['elbowL', 'wristL']) - lowOf(m, floorJ) - 0.004; };
    const s = bisect(f, -0.3, 1.2);
    return { ...p, shoulderL: [s, 0, 0.1], shoulderR: mirrorArm([s, 0, 0.1]) };
  };
  {
    // glute bridge, down: back flat on the floor, knees bent, soles flat; thigh angle solved so feet and back both touch
    const RS = 1.15; // shin angle in the body frame
    const mk = (al) => ({
      root: { rx: LY, z: LYING_Z }, neck: [0.04, 0, 0], head: [0.02, 0, 0], elbowL: [-0.05, 0, 0], elbowR: [-0.05, 0, 0],
      hipL: [-al, 0, 0.05], hipR: [-al, 0, -0.05], kneeL: [RS + al, 0, 0], kneeR: [RS + al, 0, 0], ankleL: [Math.PI / 2 - RS, 0, -0.05], ankleR: [Math.PI / 2 - RS, 0, 0.05],
      handL: [0.15, 0.12, 0.1], handR: [0.15, 0.12, 0.1],
    });
    const al = bisect((x) => { const m = measureAt(mk(x)); return lowOf(m, J_FEET) - lowOf(m, ['hips', 'spine', 'chest']); }, 0.2, 1.45);
    POSES.bridgeDown = groundPose(armsDown(mk(al), ['spine', 'chest']));
    const m = measure(POSES.bridgeDown); const feetZ = (m.zMax.ankleL + m.z.ankleL) / 2;
    const dzD = feetZ - lowOf(m, ['chest'], 'z');
    // bridge, up: hips lifted, shoulder-hip-knee in one line (hip joint straight), shins ~vertical, soles flat.
    // gamma (trunk incline) solved so feet + upper back both touch; shin lean solved so the feet stay where they were.
    const mkU = (g, lean) => ({
      root: { rx: LY - g, z: LYING_Z }, hips: [0.0, 0, 0], neck: [g * 0.75, 0, 0], head: [g * 0.25, 0, 0], elbowL: [-0.05, 0, 0], elbowR: [-0.05, 0, 0],
      hipL: [0.0, 0, 0.05], hipR: [0.0, 0, -0.05], kneeL: [Math.PI / 2 + g - lean, 0, 0], kneeR: [Math.PI / 2 + g - lean, 0, 0], ankleL: [lean, 0, -0.05], ankleR: [lean, 0, 0.05],
      handL: [0.15, 0.12, 0.1], handR: [0.15, 0.12, 0.1],
    });
    const solveG = (lean) => bisect((g) => { const mm = measureAt(mkU(g, lean)); return lowOf(mm, J_FEET) - lowOf(mm, ['chest', 'neck']); }, 0.0, 1.0, 16);
    const lean = bisect((ln) => { const mm = measureAt(mkU(solveG(ln), ln)); return (mm.zMax.ankleL + mm.z.ankleL) / 2 - lowOf(mm, ['chest'], 'z') - dzD; }, -0.4, 0.6, 14);
    const up = groundPose(armsDown(mkU(solveG(lean), lean), ['chest', 'neck']));
    const mu = measure(up); up.root.z += feetZ - (mu.zMax.ankleL + mu.z.ankleL) / 2;
    POSES.bridgeUp = up;
  }
  {
    // dead bug: on the back, arms straight up to the ceiling, hips and knees at 90 deg, lower back pressed down
    const db = {
      root: { rx: LY, z: LYING_Z }, hips: [-0.06, 0, 0], neck: [0.06, 0, 0], head: [0.02, 0, 0],
      shoulderL: [-Math.PI / 2, 0, 0.04], shoulderR: mirrorArm([-Math.PI / 2, 0, 0.04]), elbowL: [-0.04, 0, 0], elbowR: [-0.04, 0, 0],
      hipL: [-Math.PI / 2 + 0.06, 0, 0.06], hipR: [-Math.PI / 2 + 0.06, 0, -0.06], kneeL: [Math.PI / 2, 0, 0], kneeR: [Math.PI / 2, 0, 0], ankleL: [-0.15, 0, 0], ankleR: [-0.15, 0, 0],
      handL: [0.35, 0.3, 0.25], handR: [0.35, 0.3, 0.25],
    };
    POSES.deadBugA = groundPose(db);
    // B: right arm overhead (abduction path, along the floor), left leg extended just above the floor
    const legB = { hipL: [-0.12, 0, 0.04], kneeL: [0.06, 0, 0], ankleL: [0.25, 0, 0] };
    const f = (s) => { const m = measureAt({ ...db, ...legB, shoulderR: mirrorArm([s, 0, 2.86]), elbowR: [-0.05, 0, 0] }); return lowOf(m, ['wristR', 'elbowR']) - lowOf(m, J_TRUNK) - 0.03; };
    const s = bisect(f, -0.8, 0.4);
    POSES.deadBugB = groundPose({ ...db, ...legB, shoulderR: mirrorArm([s, 0, 2.86]), elbowR: [-0.05, 0, 0], wristR: mirrorArm([0, 0, -0.2]) });
    // knees to chest: thighs pulled to the chest, hands on the shins just below the knees, head on the floor
    POSES.kneesToChest = groundPose({
      root: { rx: LY, z: LYING_Z }, hips: [-0.12, 0, 0], neck: [0.1, 0, 0], head: [0.02, 0, 0],
      shoulderL: [-0.6, 0, -0.12], shoulderR: mirrorArm([-0.6, 0, -0.12]), elbowL: [-0.2, 0, 0], elbowR: [-0.2, 0, 0], wristL: [0.2, 0, 0], wristR: [0.2, 0, 0],
      hipL: [-2.2, 0, 0.12], hipR: [-2.2, 0, -0.12], kneeL: [2.25, 0, 0], kneeR: [2.25, 0, 0], ankleL: [0.25, 0, 0], ankleR: [0.25, 0, 0],
      handL: [0.75, 0.7, 0.55], handR: [0.75, 0.7, 0.55],
    });
  }
  {
    // half-kneeling hip-flexor stretch: right knee on the floor (thigh a little behind the hip), left foot forward, shin
    // vertical; front-thigh angle solved so the left sole and the right knee both touch, back toes tucked on the floor
    const E = 0.32, TS = Math.PI / 2 + 0.12;
    // solved numerically: both palms on top of the front (left) knee
    const LUNGE_ARMS = { shoulderL: [-0.523, -0.309, -0.117], elbowL: [-0.347, 0, 0], wristL: [-0.22, 0, 0], shoulderR: [-0.439, -0.511, 0.778], elbowR: [0, 0, 0], wristR: [-0.277, 0, 0] };
    const mk = (fl, ar) => ({
      // slight posterior pelvic tilt (hips back, legs counter-rotated), trunk upright, both hands resting on the front knee
      hips: [-0.16, 0, 0], spine: [0.1, 0, 0], chest: [0.02, 0, 0], neck: [0.02, 0, 0], head: [-0.02, 0, 0],
      ...LUNGE_ARMS,
      hipL: [-fl + 0.16, 0, 0.05], kneeL: [fl, 0, 0], ankleL: [0, 0, 0],
      hipR: [E + 0.16, 0, -0.05], kneeR: [TS - E, 0, 0], ankleR: [ar, 0, 0],
      handL: [0.45, 0.4, 0.3], handR: [0.45, 0.4, 0.3],
    });
    const ar = bisect((x) => { const m = measureAt(mk(1.57, x)); return lowOf(m, ['ankleR']) - lowOf(m, ['kneeR', 'hipR']); }, -1.2, 1.2);
    const fl = bisect((x) => { const m = measureAt(mk(x, ar)); return lowOf(m, ['ankleL']) - lowOf(m, ['kneeR', 'hipR']); }, 1.0, 2.2);
    POSES.lungeStretch = groundPose(mk(fl, ar));
  }
  // ---------------------------------------------------------------- reel 02: legs up the wall (wall at +z = UPWALL_Z) + desk
  // Lying like the floor poses (root.rx = -90 deg, head towards -z), the wall is at the FEET side. All three wall poses are
  // grounded with groundPose(p, { wallUp: UPWALL_Z }): back on the floor (y = 0) and the front-most point on the wall.
  const UPW = { wallUp: UPWALL_Z };
  const wristNow = (S) => { group.updateMatrixWorld(true); return bones['wrist' + S].getWorldPosition(new THREE.Vector3()).applyMatrix4(_gi.copy(group.matrixWorld).invert()); };
  {
    // arms along the body, a little out to the side, resting on the floor, palms down
    const ARMS = (p) => {
      const f = (s) => { const q = { ...p, shoulderL: [s, 0.0, 0.22], shoulderR: mirrorArm([s, 0.0, 0.22]) }; const m = measureAt(q); return lowOf(m, ['wristL', 'elbowL']) - lowOf(m, ['spine', 'chest']) - 0.004; };
      const s = bisect(f, -0.3, 1.2);
      return { ...p, shoulderL: [s, 0.0, 0.22], shoulderR: mirrorArm([s, 0.0, 0.22]), elbowL: [-0.08, 0, 0], elbowR: [-0.08, 0, 0], wristL: [0, -0.6, 0], wristR: mirrorArm([0, -0.6, 0]) };
    };
    const base = {
      root: { rx: LY, z: LYING_Z }, hips: [-0.05, 0, 0], spine: [0.02, 0, 0], neck: [0.06, 0, 0], head: [0.02, 0, 0],
      elbowL: [-0.08, 0, 0], elbowR: [-0.08, 0, 0], handL: [0.15, 0.12, 0.1], handR: [0.15, 0.12, 0.1],
    };
    // legsUpWall: legs straight and vertical, backs of the heels / calves and the glutes on the wall plane, soles up.
    // Hip flexion solved so the heels and the glutes touch the same vertical plane (legs rest on the wall, glutes close).
    const LG = 0.03; // leg spread (abduction)
    const mkS = (h) => ({ ...base, hipL: [-h, 0, LG], hipR: [-h, 0, -LG], kneeL: [0.02, 0, 0], kneeR: [0.02, 0, 0], ankleL: [0.18, 0, 0], ankleR: [0.18, 0, 0] });
    const h0 = bisect((h) => { const m = measureAt(mkS(h)); return m.zMax.ankleL - Math.max(m.zMax.hips, m.zMax.hipL); }, 1.2, 1.9);
    POSES.legsUpWall = groundPose(ARMS(mkS(h0)), UPW);
    // legsUpWallBent: tight hamstrings: thighs ~vertical (5 deg towards the head), knees bent ~45 deg, shins leaning
    // back to the wall, heels on it; glutes ~20 cm off the wall. Sole kept facing the ceiling (ankle = A - B + 0.2).
    const A = 0.08, B = 0.78;
    POSES.legsUpWallBent = groundPose(ARMS({ ...base, hipL: [-(Math.PI / 2 + A), 0, LG + 0.02], hipR: [-(Math.PI / 2 + A), 0, -LG - 0.02], kneeL: [B, 0, 0], kneeR: [B, 0, 0], ankleL: [A - B + 0.2, 0, 0], ankleR: [A - B + 0.2, 0, 0] }), UPW);
    // legsBentApproach: knees bent, thighs ~60 deg up, shins sloping down to the wall, soles flat on the wall, low
    const F = 1.05, K = 1.62;
    POSES.legsBentApproach = groundPose(ARMS({ ...base, hipL: [-F, 0, 0.08], hipR: [-F, 0, -0.08], kneeL: [K, 0, 0], kneeR: [K, 0, 0], ankleL: [F - K, 0, -0.04], ankleR: [F - K, 0, 0.04] }), UPW);
  }
  // deskSlouch: on the chair (seat SEAT_H, chair centred on the origin), pelvis tucked under, upper back rounded, head
  // pushed forward towards the screen, both hands on the laptop keyboard of createDesk placed at z = DESK.z.
  const DESK = { z: 0.3, h: 0.72, keyZ: 0, keyY: 0 }; // z (desk front edge) / keyZ / keyY solved below, group space
  {
    const mk = (a, s, e) => ({
      hips: [-0.1, 0, 0], spine: [0.4, 0, 0], chest: [0.44, 0, 0], neck: [0.24, 0, 0], head: [-0.46, 0, 0],
      shoulderL: [s, 0.1, 0.2], shoulderR: mirrorArm([s, 0.1, 0.2]), elbowL: [e, 0, 0], elbowR: [e, 0, 0], wristL: [0.15, -1.2, 0], wristR: mirrorArm([0.15, -1.2, 0]),
      hipL: [-a + 0.1, 0, 0.08], hipR: [-a + 0.1, 0, -0.08], kneeL: [a - 0.05, 0, 0], kneeR: [a - 0.05, 0, 0], ankleL: [0.05, 0, 0], ankleR: [0.05, 0, 0],
      handL: [0.3, 0.25, 0.2], handR: [0.3, 0.25, 0.2],
    });
    const S0 = -0.75, E0 = -1.1;
    const a = bisect((x) => { const g = groundPose(mk(x, S0, E0), { seat: SEAT_H }); return lowOf(measureAt(g), J_FEET); }, 1.1, 1.9);
    const sit = (s, e) => groundPose(mk(a, s, e), { seat: SEAT_H, back: SEAT_BACK + 0.02 });
    // desk front edge 10 cm behind the front of the knees (knees under the top; the desk legs stand at x = +-0.45, beside them)
    DESK.z = Math.max(measure(sit(S0, E0)).zMax.kneeL, measure(sit(S0, E0)).zMax.kneeR) - 0.1;
    // hands: for an elbow bend e, shoulder flexion s puts the lowest hand point on the keys; e is solved so the wrists sit
    // over the palm rest (DESK.z + 0.1), fingers on the keys
    const KEY_Y = DESK.h + 0.03, KEY_Z = DESK.z + 0.1;
    const sFor = (e) => bisect((s) => lowOf(measureAt(sit(s, e)), ['wristL']) - KEY_Y, -1.6, 0.2, 13);
    const e = bisect((e) => { const s = sFor(e); measureAt(sit(s, e)); return wristNow('L').z - KEY_Z; }, -2.2, -0.1, 12);
    POSES.deskSlouch = sit(sFor(e), e);
    measureAt(POSES.deskSlouch); const w = wristNow('L'); DESK.keyZ = w.z; DESK.keyY = KEY_Y;
  }
  // ---------------------------------------------------------------- reel 08: 90/90 heel drag on a chair + the "combo" slouch
  // heelDragSetup / heelDragPull / heelDragInhale: lying on the back (LYING conventions, head towards -z), hips and knees
  // ~90 deg, calves resting on the seat of createChair (seat top SEAT_H), both palms on the forehead, elbows out wide.
  // The chair stands on the same surface as Rig (the mat): HEEL_DRAG_CHAIR is its placement in rig.group space
  // (x, y, z, ry; ry = PI: seat front facing Rig, backrest beyond the feet). Use heelDragChair(rig, chair) to place it.
  // opts.r8 (debug): overrides of the R8 numbers below.
  const HEEL_DRAG_CHAIR = { x: 0, y: 0, z: 0, ry: Math.PI };
  {
    const R8 = Object.assign({
      pad: 0.0,           // extra allowance for the joggers under the calves (0: the sampled joggers already sit right on the seat)
      gap: 0.002,         // calf / heel above the seat top
      back: 0.165,        // chair centre = sole z - back (backrest front ~0.18 from the centre: soles ~2 cm clear of it)
      hips0: 0.08, spine0: -0.07, tilt: 0.25, ribs: 0.14, ank: 0.08, // setup: slight lumbar arch; pull: pelvis rotated back by tilt
      palm: -1, flat: 12, fy: 1.758, tipX: 0.03, tipXIn: 0.02, skin: 0.009,  // palm: side of the mitten that faces the skin (-1: medial in the bind pose); fy: forehead height (bind y); hand points stay at least this far outside the skin (headband ~6.5 mm)
      ex: 0.2, ey: 0.045, ez: -0.22, exIn: 0.04, eyIn: -0.005, ewIn: 3, // elbow target (from the shoulder); inhale: wider, weight ewIn
    }, opts.r8 || {});
    const V3 = THREE.Vector3;
    const nBody = Math.ceil(gBody.attributes.position.count / 4), nPants = Math.ceil(gPants.attributes.position.count / 3);
    const LEGJ = ['kneeL', 'kneeR', 'ankleL', 'ankleR'].map((j) => JOINTS.indexOf(j));
    // lowest point of the lower legs over the seat (z0..z1), joggers counted R8.pad lower (valid right after measureNow)
    const seatLow = (z0, z1) => {
      let mn = 1e9;
      for (let v = 0; v < SAMP.n; v++) {
        if (_SZ[v] < z0 || _SZ[v] > z1 || !LEGJ.includes(SAMP.tag[v])) continue;
        const y = _SY[v] - (v >= nBody && v < nBody + nPants ? R8.pad : 0);
        if (y < mn) mn = y;
      }
      return mn;
    };
    const soleZ = (m) => Math.max(m.zMax.ankleL, m.zMax.ankleR);
    // legs: absolute thigh flexion h (thigh angle in the trunk frame, PI/2 = vertical), knee bend k (k = h: shin level)
    const legs = (t, h, k) => {
      const hp = (t.hips || [0])[0];
      return { ...t, hipL: [-h - hp, 0, 0.05], hipR: [-h - hp, 0, -0.05], kneeL: [k, 0, 0], kneeR: [k, 0, 0], ankleL: [R8.ank, 0, -0.04], ankleR: [R8.ank, 0, 0.04] };
    };
    const contact = (p, cz) => { const g = groundPose(p); const m = measureAt(g); return { g, low: seatLow(cz - 0.22, cz + 0.22), sole: soleZ(m) }; };
    const SEAT = SEAT_H + R8.gap;
    const trunk0 = {
      root: { rx: LY, z: LYING_Z }, hips: [R8.hips0, 0, 0], spine: [R8.spine0, 0, 0], chest: [0.0, 0, 0], neck: [0.05, 0, 0], head: [0.02, 0, 0],
      handL: [0.12, 0.1, 0.1], handR: [0.12, 0.1, 0.1],
    };
    // setup: knees 90 deg; the thigh h is solved so the calves rest on the seat (shins level when the thigh is long enough,
    // else the thigh leans a few degrees past vertical and the shins rise a little); the chair follows the soles (2 passes)
    let cz = contact(legs(trunk0, Math.PI / 2, Math.PI / 2), 0).sole - R8.back, h0 = Math.PI / 2;
    for (let it = 0; it < 2; it++) {
      const top = contact(legs(trunk0, Math.PI / 2, Math.PI / 2), cz).low;
      // calves higher than the seat at a vertical thigh: tilt the thighs towards the chair; lower: towards the head
      h0 = top >= SEAT ? bisect((h) => contact(legs(trunk0, h, h), cz).low - SEAT, 1.0, Math.PI / 2, 16)
        : bisect((h) => contact(legs(trunk0, h, Math.PI / 2), cz).low - SEAT, Math.PI / 2, 2.1, 16);
      const kk = top >= SEAT ? h0 : Math.PI / 2;
      cz = contact(legs(trunk0, h0, kk), cz).sole - R8.back;
      HEEL_DRAG_CHAIR.k0 = kk;
    }
    const k0 = HEEL_DRAG_CHAIR.k0; delete HEEL_DRAG_CHAIR.k0;
    HEEL_DRAG_CHAIR.z = cz;
    const SOLE0 = contact(legs(trunk0, h0, k0), cz).sole;
    // other trunk: the chair does not move. Thigh h (outer) keeps the soles at the same z, knee k (inner) lowers / lifts
    // the shin so the calves rest on the seat again (a near-vertical thigh barely changes the knee height)
    const legsFor = (t, tag) => {
      const kFor = (h) => bisect((k) => contact(legs(t, h, k), cz).low - SEAT, h + k0 - h0 - 0.35, h + k0 - h0 + 0.35, 13);
      const h = bisect((x) => contact(legs(t, x, kFor(x)), cz).sole - SOLE0, h0 - 0.3, h0 + 0.3, 12);
      const g = groundPose(legs(t, h, kFor(h)));
      HEEL_DRAG_CHAIR['legs' + tag] = [+h.toFixed(3), +(g.kneeL[0]).toFixed(3)]; // info: [thigh, knee]
      return g;
    };
    // lumbar flexion solved so the upper back (chest) and the lower back (spine) both touch the floor
    const flatBack = (t, lo, hi) => {
      const s = bisect((x) => { const m = measureAt(groundPose(legs({ ...t, spine: [x, 0, 0] }, h0, k0))); return m.y.chest - m.y.spine; }, lo, hi, 16);
      return { ...t, spine: [s, 0, 0] };
    };
    // ---- hands on the forehead: per arm, shoulder (3) + elbow (1) + wrist (3) solved by coordinate descent so the hand
    // lies across the forehead (fingertips near the midline, heel of the hand over the temple), palm towards the skin and
    // every hand point at least R8.skin outside it (tested with the body SDF, in the head's bind space), elbow out wide.
    const _mh = new THREE.Matrix4(), _mw = new THREE.Matrix4(), _q = new V3();
    const iH = JOINTS.indexOf('head');
    const HP = {};
    for (const S of ['L', 'R']) {
      const W = JP['wrist' + S], d = S === 'L' ? dirL : dirR, sx = S === 'L' ? 1 : -1, all = [];
      for (const t of [0.02, 0.06, 0.1, 0.14]) for (const dz of [-0.03, 0.03]) for (const dx of [-0.02, 0.02]) all.push(new V3(...comb(W, 1, d, t, [0, 0, 1], dz, [1, 0, 0], dx)));
      const at = (t, dx = 0) => new V3(...comb(W, 1, d, t, [1, 0, 0], dx));
      const palmPts = []; for (const t of [0.03, 0.08, 0.13]) for (const dz of [-0.025, 0.025]) palmPts.push(new V3(...comb(W, 1, d, t, [0, 0, 1], dz, [1, 0, 0], R8.palm * sx * 0.02)));
      HP[S] = { all, palmPts, ends: [-0.03, 0, 0.03].map((dz) => new V3(...comb(W, 1, d, 0.175, [0, 0, 1], dz))), tip: at(0.14), mid: at(0.085), base: at(0.03), palm: at(0.085, R8.palm * sx * 0.02), back: at(0.085, -R8.palm * sx * 0.02), iW: JOINTS.indexOf('wrist' + S) };
    }
    const sdf = (v) => bodySDF(v.x, v.y, v.z);
    function handsOnForehead(pose, wide = 0) {
      const p = { ...pose };
      for (const S of ['L', 'R']) {
        const sx = S === 'L' ? 1 : -1, sh = 'shoulder' + S, eb = 'elbow' + S, wr = 'wrist' + S, H = HP[S];
        setPose(p); _gi.copy(group.matrixWorld).invert();
        const shp = bones[sh].getWorldPosition(new V3()).applyMatrix4(_gi);
        const eT = new V3(shp.x + sx * (R8.ex + R8.exIn * wide), R8.ey + R8.eyIn * wide, shp.z + R8.ez);
        const tx = R8.tipX + R8.tipXIn * wide, tipT = new V3(sx * tx, R8.fy, 0.104), baseT = new V3(sx * (tx + 0.106), R8.fy - 0.006, 0.04);
        let stage = 0;
        const f = (x) => {
          p[sh] = [x[0], x[1], x[2]]; p[eb] = [x[3], 0, 0]; p[wr] = [x[4], x[5], x[6]];
          setPose(p);
          _mh.copy(bones.head.matrixWorld).multiply(skeleton.boneInverses[iH]).invert();
          _mw.copy(bones[wr].matrixWorld).multiply(skeleton.boneInverses[H.iW]).premultiply(_mh);
          const q = (v) => _q.copy(v).applyMatrix4(_mw);
          let e = q(H.tip).distanceToSquared(tipT) + q(H.base).distanceToSquared(baseT);
          for (const a of H.all) { const s = sdf(q(a)); if (s < R8.skin) e += 2000 * (R8.skin - s) ** 2; }
          for (const a of H.ends) { q(a); if (sx * _q.x < 0.006) e += 2000 * (0.006 - sx * _q.x) ** 2; } // fingertips stay on their own side: the mirrored hands never overlap
          if (stage) for (const a of H.palmPts) e += R8.flat * (sdf(q(a)) - (R8.skin + 0.003)) ** 2; // palm flat on the skin
          else for (const a of [H.tip, H.mid, H.base]) e += 30 * (sdf(q(a)) - (R8.skin + 0.02)) ** 2;
          const sp = sdf(q(H.palm)), sb = sdf(q(H.back)); if (sp > sb - 0.03) e += 30 * (sp - sb + 0.03) ** 2;
          const ep = bones[eb].getWorldPosition(new V3()).applyMatrix4(_gi);
          e += (wide ? R8.ewIn : 0.5) * ep.distanceToSquared(eT); if (ep.y < 0.042) e += 400 * (0.042 - ep.y) ** 2;
          return e;
        };
        const descend = (x, best, s0, s1) => {
          for (let step = s0; step > s1; step *= 0.65) for (let it = 0; it < 10; it++) {
            let imp = false;
            for (let i = 0; i < 7; i++) for (const dd of [step, -step]) {
              const y = x.slice(); y[i] += dd; if (i === 3) y[3] = Math.min(-0.2, Math.max(-2.6, y[3]));
              const v = f(y); if (v < best) { best = v; x = y; imp = true; }
            }
            if (!imp) break;
          }
          return [x, best];
        };
        // multi-start (goal-post family: abduction z, humeral rotation x, elbow bend), or warm start from a previous pose
        const starts = [];
        if (pose[sh]) starts.push([...pose[sh], pose[eb][0], ...pose[wr]]);
        for (const rx of [-0.5, -0.9, -1.3]) for (const rz of [1.1, 1.5]) for (const el of [-1.8, -2.3]) starts.push([...(sx > 0 ? [rx, 0, rz] : mirrorArm([rx, 0, rz])), el, 0, 0, 0]);
        let x = null, best = 1e9;
        for (const st of starts) { const [y, v] = descend(st, f(st), 0.3, 0.04); if (v < best) { best = v; x = y; } }
        [x, best] = descend(x, best, 0.05, 0.002);
        stage = 1; [x, best] = descend(x, f(x), 0.08, 0.0015); // then: palm flat on the forehead
        f(x); // leaves p with the best values
        // report: closest hand point to the skin (m)
        let mn = 1e9; for (const a of H.all) mn = Math.min(mn, sdf(_q.copy(a).applyMatrix4(_mw)));
        HEEL_DRAG_CHAIR['skin' + S + (wide ? 'W' : '')] = +mn.toFixed(4);
        if (opts.r8 && opts.r8.dbg) { const tq = _q.copy(H.tip).applyMatrix4(_mw).clone(), bq = _q.copy(H.base).applyMatrix4(_mw).clone(); console.warn('[r8arm]', S, wide, 'tip', tq.toArray().map((v) => v.toFixed(3)).join(','), 'T', tipT.toArray().join(','), 'base', bq.toArray().map((v) => v.toFixed(3)).join(','), 'elb', bones[eb].getWorldPosition(new V3()).applyMatrix4(_gi).toArray().map((v) => v.toFixed(3)).join(','), 'eT', eT.toArray().map((v) => v.toFixed(3)).join(','), 'x', x.map((v) => v.toFixed(2)).join(','), 'E', best.toFixed(5)); }
      }
      setPose({});
      return p;
    }
    // setup
    const setup = groundPose(legs(trunk0, h0, k0));
    POSES.heelDragSetup = groundPose(handsOnForehead(setup));
    // pull: posterior tilt (tailbone curls up, lumbar flattens), heels press down into the seat (legs re-solved)
    const trunkP = flatBack({ ...trunk0, hips: [R8.hips0 - R8.tilt, 0, 0], chest: [0.02, 0, 0], neck: [0.06, 0, 0] }, -0.1, R8.tilt + 0.4);
    const pull = legsFor(trunkP, 'Pull');
    POSES.heelDragPull = groundPose(handsOnForehead({ ...pull, ...armsOnly(POSES.heelDragSetup) }, 0));
    // inhale: as pull, ribcage lifts / opens (chest extension), neck flexes back so the head stays down, elbows wider
    const trunkI = flatBack({ ...trunkP, chest: [0.02 - R8.ribs, 0, 0], neck: [0.06 + R8.ribs * 0.8, 0, 0] }, -0.2, R8.tilt + 0.5);
    const inh = legsFor(trunkI, 'Inhale');
    POSES.heelDragInhale = groundPose(handsOnForehead({ ...inh, ...armsOnly(POSES.heelDragPull) }, 1));
    function armsOnly(q) { const o = {}; for (const k of ['shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR']) o[k] = q[k]; return o; }
    HEEL_DRAG_CHAIR.h0 = +h0.toFixed(3); HEEL_DRAG_CHAIR.k0 = +k0.toFixed(3);
  }
  // compSlouch (reel 08 "THE COMBO"): standing, the anterior tilt of `tilted` PLUS a rounded upper back, shoulders rolled
  // forward, head poked forward, chest caved; arms hang a little in front of the body, hands clear of the joggers.
  POSES.compSlouch = ground({
    ...tiltedBase, belly: 1.24,
    spine: [-0.44, 0, 0], chest: [0.36, 0, 0], neck: [0.3, 0, 0], head: [-0.4, 0, 0],
    shoulderL: [0.14, 0.22, 0.035], shoulderR: mirrorArm([0.14, 0.22, 0.035]), elbowL: [-0.22, 0, 0], elbowR: [-0.22, 0, 0],
    wristL: [0, 0.2, 0], wristR: mirrorArm([0, 0.2, 0]),
    ...(opts.r8 && opts.r8.slouch ? opts.r8.slouch : {}),
  });
  // blendGround(a, b, k, opts): lerpPose + groundPose in one call, for blends between floor / wall poses whose straight
  // lerp would sink into the floor or the wall (e.g. legsBentApproach -> legsUpWall, legsUpWallBent -> legsUpWall:
  // pass { wallUp: UPWALL_Z } so the feet stay on the wall while the glutes slide in). Call it EVERY FRAME of the blend
  // (~0.5 ms); it returns a plain pose for setPose and leaves the rig in its rest pose until then.
  function blendGround(a, b, k, o = {}) { return groundPose(lerpPose(a, b, k), o); }
  setPose({});

  // ---------------------------------------------------------------- xray + highlight
  let xr = 0;
  const hlK = new Array(REG.length).fill(0);
  const COOL = new THREE.Color('#7FD0FF');
  function updLumbar() {
    const k = hlK[0];
    lumbarMat.uniforms.uHot.value = k; lumbarMat.uniforms.cHot.value.copy(shared.uHlC.value[0]);
    lumbarHalo.uniforms.cInk.value.copy(COOL).lerp(shared.uHlC.value[0], k);
    lumbarGlow.material.color.copy(shared.uHlC.value[0]);
    lumbarGlow.material.opacity = 0.85 * k * xr;
    lumbarGlow.visible = k * xr > 0.002;
  }
  function setXray(k) {
    xr = clampN(k, 0, 1);
    shared.uX.value = xr;
    const on = xr > 0.001;
    const op = clampN(xr * 1.4, 0, 1);
    boneMat.uniforms.uOp.value = lumbarMat.uniforms.uOp.value = pelvisMat.uniforms.uOp.value = op;
    boneInk.uniforms.uOp.value = op * 0.9;
    boneHalo.uniforms.uOp.value = lumbarHalo.uniforms.uOp.value = op * 0.42;
    spineGroup.visible = on; preBody.visible = prePants.visible = on;
    for (const b of [pelvis, ...femurs]) b.visible = on;
    outlineUniforms.uPx.value = C.outline * (1 - 0.45 * xr);
    thinOutlineMat.uniforms.uPx.value = C.outline * 0.6 * (1 - 0.55 * xr);
    handOutline.uniforms.uPx.value = C.outline * 0.72 * (1 - 0.5 * xr);
    outlineUniforms.uOp.value = 1 - 0.4 * xr; // inner silhouettes (arm over the back) must not cross the spine
    eyeGlowMat.opacity = 0.85 * (1 - 0.3 * xr);
    if (on) updateSpine();
    updLumbar();
  }
  // side (hipFlexors only): 'L' / 'R' lights one side, omitted = both
  function highlight(region, k = 1, color = '#FF5A4E', side) {
    const i = REG.indexOf(region); if (i < 0) return;
    if (region === 'hipFlexors') shared.uHfSide.value = side === 'L' ? 1 : side === 'R' ? -1 : 0;
    hlK[i] = clampN(k, 0, 1);
    shared.uHl.value[i] = hlK[i]; shared.uHlC.value[i].set(color);
    if (i === 0) updLumbar();
  }
  // runtime skin colour (opts.skin): recomputes the toon steps in place; every skin piece (body + hands) follows
  function setSkin(c) {
    const sh = shades(c, [0.025, 0.05, -0.13], [0.05, 0.02, -0.27], [-0.03, 0.05, 0.14]);
    for (const k of ['base', 'shade', 'deep', 'hi']) SH_SKIN[k].copy(sh[k]);
    C.skin = c;
  }
  function dispose() {
    for (const g of [gBody, gPants, gVert, gPelvis, ...extraGeoms, ...shoeG, gBand, gWB]) g.dispose();
    femurs.forEach((f) => f.children[0].geometry.dispose());
    for (const m of [...mats, depthMat, outlineMat, thinOutlineMat, handOutline, boneMat, lumbarMat, pelvisMat, boneInk, boneHalo, lumbarHalo, eyeMat, eyeInk, eyeGlow, eyeGlowMat, ...eyeGlowMats, lumbarGlow.material]) m.dispose();
    eyeGlowMat.map.dispose();
    skeleton.dispose(); group.removeFromParent();
  }
  // compile every shader variant up front (x-ray bones are invisible at rest, so a plain first render would not):
  // avoids a multi-second hitch on the first x-ray frame of a clip
  function prewarm(renderer, camera, scene) {
    const x = xr; setXray(1); renderer.compile(scene || group, camera); renderer.render(scene || group, camera);
    setXray(0); renderer.render(scene || group, camera); setXray(x); renderer.getContext().finish();
  }
  setPose({}); setXray(0);
  const stats = { ms: Math.round(performance.now() - t0), bodyVerts: gBody.attributes.position.count, pantsVerts: gPants.attributes.position.count };
  group.userData.stats = stats;
  return { group, setPose, POSES, lerpPose, setXray, highlight, setSkin, prewarm, dispose, groundPose, measure, blendGround, HEEL_DRAG_CHAIR, SEAT_H, SEAT_BACK, WALL_Z, LYING_Z, UPWALL_Z, DESK, REGIONS: REG.slice(), bones, skeleton, materials: { skin: mSkin, pants: mPants, shoe: mShoe, band: mBand, outline: outlineMat }, uniforms: shared, stats, meshes: { body: meshBody, pants: meshPants, outlineBody: olBody, outlinePants: olPants } };
}

// (reel 08) places a createChair() group for the heelDrag* poses: on the surface Rig lies on (the mat top = rig.group.y),
// seat front facing Rig, calves on the seat. Follows rig.group's position / rotation. Returns the chair.
//   const chair = createChair(THREE, { uniforms: rig.uniforms }); scene.add(chair); heelDragChair(rig, chair);
export function heelDragChair(rig, chair) {
  const c = rig.HEEL_DRAG_CHAIR; rig.group.updateMatrixWorld(true);
  chair.position.set(c.x, c.y, c.z).applyMatrix4(rig.group.matrixWorld);
  chair.quaternion.copy(rig.group.quaternion); chair.rotateY(c.ry);
  return chair;
}

// ---------------------------------------------------------------- one-line scene setup for clip shots
//   const { rig, update } = addRigToScene(THREE, scene, { skin: '#5BB8F5' });   ...   rig.setPose(p); update();
// Adds the rig, a matching key / fill / rim light setup (three.js lights for any standard material in the clip; the rig's
// own toon shader reads the same directions through its uniforms) and a soft elliptical contact shadow under the feet.
export function addRigToScene(THREE, scene, opts = {}) {
  const rig = createRig(THREE, opts);
  scene.add(rig.group);
  const lights = new THREE.Group(); lights.name = 'RigLights';
  const key = new THREE.DirectionalLight('#FFFFFF', 2.2); key.position.set(-2.5, 3.1, 3.1);
  const fill = new THREE.HemisphereLight('#BFE3FF', '#0B1A3A', 0.7);
  const rim = new THREE.DirectionalLight(opts.rim || '#C6F432', 1.4); rim.position.set(3.4, 1.3, -1.6);
  lights.add(key, fill, rim); scene.add(lights);
  rig.uniforms.uKey.value.copy(key.position).normalize();
  rig.uniforms.uRimDir.value.copy(rim.position).normalize();
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d'); const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(2,6,20,0.62)'); gr.addColorStop(0.55, 'rgba(2,6,20,0.3)'); gr.addColorStop(1, 'rgba(2,6,20,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.001; shadow.scale.set(0.75, 0.42, 1); shadow.renderOrder = -1;
  scene.add(shadow);
  const tmp = new THREE.Vector3();
  // call after setPose: keeps the shadow under the feet (x/z) and widens it with the stance
  const tmpH = new THREE.Vector3(), tmpP = new THREE.Vector3();
  function update() {
    rig.bones.ankleL.getWorldPosition(tmp); const ax = tmp.x, az = tmp.z;
    rig.bones.ankleR.getWorldPosition(tmp);
    const gy = rig.group.position.y;
    rig.bones.head.getWorldPosition(tmpH);
    const lying = tmpH.y - gy < 0.75; // floor poses (lying / kneeling low): the shadow stretches from the head to the feet
    if (!lying) {
      shadow.position.set((ax + tmp.x) / 2, 0.001 + gy, (az + tmp.z) / 2 + 0.03);
      shadow.scale.set(Math.max(0.75, Math.abs(ax - tmp.x) + 0.5), 0.42, 1);
      shadow.rotation.set(-Math.PI / 2, 0, 0);
    } else {
      rig.bones.hips.getWorldPosition(tmpP);
      const fx = (ax + tmp.x) / 2, fz = (az + tmp.z) / 2, dx = fx - tmpH.x, dz = fz - tmpH.z;
      shadow.position.set((fx + tmpH.x) / 2 * 0.5 + tmpP.x * 0.5, 0.001 + gy, (fz + tmpH.z) / 2 * 0.5 + tmpP.z * 0.5);
      shadow.scale.set(0.6, Math.hypot(dx, dz) + 0.55, 1);
      shadow.rotation.set(-Math.PI / 2, 0, Math.atan2(dx, -dz));
    }
  }
  update();
  // perf: ~1 ms/frame CPU+GPU after warm-up (450-frame test, ?shot=rig&perf=1); call prewarm once before the first frame
  const prewarm = (renderer, camera) => rig.prewarm(renderer, camera, scene);
  function dispose() { rig.dispose(); scene.remove(lights, shadow); shadow.geometry.dispose(); shadow.material.dispose(); tex.dispose(); }
  return { rig, lights, key, fill, rim, shadow, update, prewarm, dispose };
}
