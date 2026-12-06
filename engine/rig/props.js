// Props in Rig's style: 3-step cel-shading (same formula as rig.js: key light from uKey, in camera
// space) + black inverted-hull outline with constant pixel thickness. Flat colours, no textures.
//   import { createChair, createWall, createMat, toonify } from '../rig/props.js';
//   const chair = createChair(THREE, { uniforms: rig.uniforms });  scene.add(chair);       // seat at 0.46 (= rig.SEAT_H)
//   const wall = createWall(THREE, { w: 3, h: 2.6 }); wall.position.z = rig.WALL_Z; scene.add(wall); // face at local z 0
//   const mat = createMat(THREE); scene.add(mat); rig.group.position.y = mat.userData.top;     // Rig lying on the mat
//   toonify(THREE, anyMesh, { color: '#3C4A66' })  -> same look on any mesh (adds the outline as a child mesh)
// opts.uniforms: pass rig.uniforms so props share the exact light direction and resolution as Rig.
// Every object returns a THREE.Group; .userData.dispose() frees geometries and materials.

const INK = '#05070F';

function shadesOf(THREE, base, sh = [0.0, 0.0, -0.09], dp = [0.0, 0.0, -0.17], hi = [0, 0, 0.06]) {
  const b = new THREE.Color(base), hsl = {}; b.getHSL(hsl);
  const cl = (x) => Math.min(1, Math.max(0, x));
  const mk = (o) => new THREE.Color().setHSL((hsl.h + o[0] + 1) % 1, cl(hsl.s + o[1]), cl(hsl.l + o[2]));
  return { base: b, shade: mk(sh), deep: mk(dp), hi: mk(hi) };
}

function sharedU(THREE, o) {
  const u = o.uniforms || {};
  return {
    uKey: u.uKey || { value: new THREE.Vector3(-0.5, 0.62, 0.62).normalize() },
    uRimDir: u.uRimDir || { value: new THREE.Vector3(0.86, 0.32, -0.4).normalize() },
    uRes: u.uRes || { value: new THREE.Vector2(1080, 1920) },
  };
}

export function toonMaterial(THREE, color, o = {}) {
  const S = shadesOf(THREE, color);
  const U = sharedU(THREE, o);
  return new THREE.ShaderMaterial({
    uniforms: {
      ...U, cBase: { value: S.base }, cShade: { value: S.shade }, cDeep: { value: S.deep }, cHi: { value: S.hi },
      cRim: { value: new THREE.Color(o.rimColor || '#8D9AB3') }, uRimAmt: { value: o.rim ?? 0.25 }, uHiAmt: { value: o.hi ?? 0.5 }, uOpac: { value: 1 },
    },
    vertexShader: /* glsl */`
      varying vec3 vN; varying vec3 vV;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`
      uniform vec3 cBase, cShade, cDeep, cHi, cRim, uKey, uRimDir; uniform float uRimAmt, uHiAmt, uOpac;
      varying vec3 vN; varying vec3 vV;
      float aas(float t, float v) { float w = max(fwidth(v) * 0.8, 1e-4); return smoothstep(t - w, t + w, v); }
      void main() {
        vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(vV), L = normalize(uKey);
        float lit = dot(N, L) * 0.5 + 0.5;
        vec3 c = mix(cDeep, cShade, aas(0.36, lit));
        c = mix(c, cBase, aas(0.585, lit));
        float spec = pow(max(dot(N, normalize(L + V)), 0.0), 10.0);
        c = mix(c, cHi, aas(0.9, lit + spec * 0.1) * uHiAmt);
        float fr = 1.0 - clamp(dot(N, V), 0.0, 1.0);
        c = mix(c, cRim, aas(0.86, fr) * aas(0.3, dot(N, normalize(uRimDir))) * uRimAmt);
        gl_FragColor = vec4(c, uOpac);
        #include <colorspace_fragment>
      }`,
    transparent: !!o.transparent,
  });
}

export function outlineMaterial(THREE, o = {}) {
  const U = sharedU(THREE, o);
  return new THREE.ShaderMaterial({
    uniforms: { uPx: { value: o.outline ?? 4.6 }, uRes: U.uRes, cInk: { value: new THREE.Color(o.ink || INK) }, uOp: { value: 1 } },
    vertexShader: /* glsl */`
      uniform float uPx; uniform vec2 uRes;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 n = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
        vec4 cn = projectionMatrix * vec4(n, 0.0);
        vec2 d = cn.xy * uRes; float l = length(d);
        d = l > 1e-6 ? d / l : vec2(0.0);
        gl_Position.xy += d * uPx * 2.0 / uRes * gl_Position.w;
        gl_Position.z += 0.0004 * gl_Position.w;
      }`,
    fragmentShader: /* glsl */`uniform vec3 cInk; uniform float uOp; void main() { gl_FragColor = vec4(cInk, uOp);
      #include <colorspace_fragment>
    }`,
    side: THREE.BackSide, transparent: true,
  });
}

// smooth-normal copy of a geometry (hard-edged boxes would split the hull at the corners)
function hullGeometry(THREE, g) {
  const src = g.index ? g.toNonIndexed() : g.clone();
  const p = src.attributes.position, n = p.count;
  const key = (i) => `${Math.round(p.getX(i) * 1e4)},${Math.round(p.getY(i) * 1e4)},${Math.round(p.getZ(i) * 1e4)}`;
  const map = new Map(), pos = [], idx = [];
  for (let i = 0; i < n; i++) {
    const k = key(i); let j = map.get(k);
    if (j === undefined) { j = pos.length / 3; map.set(k, j); pos.push(p.getX(i), p.getY(i), p.getZ(i)); }
    idx.push(j);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx); out.computeVertexNormals();
  src.dispose();
  return out;
}

// gives any mesh the Rig look: toon material (opts.color) + an inverted-hull outline child. Returns the mesh.
export function toonify(THREE, mesh, o = {}) {
  const mats = [], geos = [];
  if (o.color || !(mesh.material && mesh.material.isShaderMaterial)) {
    const c = o.color || (mesh.material && mesh.material.color ? '#' + mesh.material.color.getHexString() : '#5A6680');
    mesh.material = toonMaterial(THREE, c, o); mats.push(mesh.material);
  }
  if (o.outline !== 0) {
    const hg = hullGeometry(THREE, mesh.geometry); geos.push(hg);
    const om = outlineMaterial(THREE, o); mats.push(om);
    const ol = new THREE.Mesh(hg, om); ol.renderOrder = 2; ol.name = (mesh.name || 'prop') + '-outline';
    mesh.add(ol); mesh.userData.outline = ol;
  }
  mesh.renderOrder = 1;
  const prev = mesh.userData.dispose;
  mesh.userData.dispose = () => { prev && prev(); mats.forEach((m) => m.dispose()); geos.forEach((g) => g.dispose()); mesh.geometry.dispose(); };
  return mesh;
}

// rounded box without addons: a box whose corners are pushed onto spheres (radius r), smooth enough for toon bands
function roundedBox(THREE, w, h, d, r = 0.01, seg = 4) {
  const g = new THREE.BoxGeometry(w, h, d, seg * 2, seg * 2, seg * 2);
  const p = g.attributes.position, hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r, v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    c.set(Math.max(-hw, Math.min(hw, v.x)), Math.max(-hh, Math.min(hh, v.y)), Math.max(-hd, Math.min(hd, v.z)));
    v.sub(c); if (v.lengthSq() > 0) v.setLength(r); v.add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

function part(THREE, grp, geo, color, o, pos, rot) {
  const m = new THREE.Mesh(geo, null); toonify(THREE, m, { ...o, color });
  m.position.set(...pos); if (rot) m.rotation.set(...rot); grp.add(m); return m;
}
function finish(grp) {
  grp.userData.dispose = () => grp.traverse((c) => { if (c.userData && c.userData.dispose && c !== grp) c.userData.dispose(); });
  return grp;
}

// simple chair, centred on the origin, facing +z: seat top at opts.seat (0.46), seat 0.46 x 0.44, backrest behind (-z)
export function createChair(THREE, o = {}) {
  const seat = o.seat ?? 0.46, W = o.w ?? 0.46, D = o.d ?? 0.44, T = 0.05;
  const cSeat = o.color || '#46577A', cFrame = o.frame || '#2A3450';
  const grp = new THREE.Group(); grp.name = 'chair';
  part(THREE, grp, roundedBox(THREE, W, T, D, 0.018), cSeat, o, [0, seat - T / 2, 0]);
  const legH = seat - T, lg = roundedBox(THREE, 0.04, legH, 0.04, 0.012, 2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(THREE, grp, lg, cFrame, o, [sx * (W / 2 - 0.035), legH / 2, sz * (D / 2 - 0.035)]);
  // backrest: two posts + a curved-looking panel (slightly reclined)
  const postH = 0.5;
  for (const sx of [-1, 1]) part(THREE, grp, roundedBox(THREE, 0.04, postH, 0.04, 0.012, 2), cFrame, o, [sx * (W / 2 - 0.035), seat + postH / 2 - 0.02, -D / 2 + 0.02], [-0.06, 0, 0]);
  part(THREE, grp, roundedBox(THREE, W - 0.02, 0.22, 0.04, 0.016), cSeat, o, [0, seat + 0.33, -D / 2 + 0.005], [-0.06, 0, 0]);
  grp.userData.seat = seat; grp.userData.backZ = -D / 2 + 0.03;
  return finish(grp);
}

// wall slab: front face on the local plane z = 0 (facing +z), bottom at y = 0, plus a darker baseboard
export function createWall(THREE, o = {}) {
  const w = o.w ?? 3, h = o.h ?? 2.6, t = o.t ?? 0.08;
  const grp = new THREE.Group(); grp.name = 'wall';
  part(THREE, grp, roundedBox(THREE, w, h, t, 0.012, 2), o.color || '#2A3858', { ...o, hi: 0.15, rim: 0.0 }, [0, h / 2, -t / 2]);
  part(THREE, grp, roundedBox(THREE, w, 0.1, 0.02, 0.006, 2), o.base || '#1C2742', { ...o, hi: 0.1, rim: 0.0 }, [0, 0.05, 0.01]);
  return finish(grp);
}

// exercise mat on the floor, centred on the origin, long side along z; userData.top = its thickness
export function createMat(THREE, o = {}) {
  const w = o.w ?? 0.66, l = o.l ?? 1.9, t = o.t ?? 0.014;
  const grp = new THREE.Group(); grp.name = 'mat';
  part(THREE, grp, roundedBox(THREE, w, t, l, t * 0.45, 2), o.color || '#30343D', { ...o, hi: 0.2, rim: 0.1, outline: o.outline ?? 3.2 }, [0, t / 2, 0]);
  grp.userData.top = t;
  return finish(grp);
}

// optional: a big flat floor slab in the same palette (the brief mostly uses only the contact shadow)
export function createFloor(THREE, o = {}) {
  const w = o.w ?? 8, d = o.d ?? 8;
  const grp = new THREE.Group(); grp.name = 'floor';
  part(THREE, grp, new THREE.BoxGeometry(w, 0.02, d), o.color || '#142448', { ...o, hi: 0, rim: 0, outline: 0 }, [0, -0.01, 0]);
  return finish(grp);
}

// (reel 02) desk + laptop. Origin on the floor, x centred; the FRONT edge (the side the sitter faces) is on the local plane
// z = 0 and the desk extends towards +z, so with the chair at the origin (facing +z): desk.position.z = rig.DESK.z.
// Top surface at opts.h (0.72 = rig.DESK.h). The laptop sits near the front edge, keyboard centred at userData.keyZ,
// screen at the back of the laptop, tilted back and facing the sitter (-z). userData: { top, keyZ, keyY, depth, laptop }.
export function createDesk(THREE, o = {}) {
  const h = o.h ?? 0.72, W = o.w ?? 1.0, D = o.d ?? 0.6, T = 0.035;
  const cTop = o.color || '#56688F', cLeg = o.frame || '#2A3450';
  const grp = new THREE.Group(); grp.name = 'desk';
  part(THREE, grp, roundedBox(THREE, W, T, D, 0.012, 3), cTop, { ...o, hi: 0.35 }, [0, h - T / 2, D / 2]);
  const legH = h - T, lg = roundedBox(THREE, 0.045, legH, 0.045, 0.012, 2);
  for (const sx of [-1, 1]) for (const sz of [0, 1]) part(THREE, grp, lg, cLeg, o, [sx * (W / 2 - 0.05), legH / 2, sz ? D - 0.05 : 0.05]);
  // a thin rail under the top, back side only (keeps the knee space open in profile)
  part(THREE, grp, roundedBox(THREE, W - 0.1, 0.07, 0.025, 0.008, 2), cLeg, o, [0, h - T - 0.035, D - 0.05]);
  // laptop: base (keyboard deck + darker key plate + track pad) and a tilted lid with a glowing screen
  const lap = new THREE.Group(); lap.name = 'laptop';
  const LW = o.lw ?? 0.34, LD = 0.235, LT = 0.018, kz = o.keyZ ?? 0.12; // kz: keyboard centre from the desk front edge
  const baseZ = kz + 0.03; // base centre (keys sit in the back half, palm rest in front)
  part(THREE, lap, roundedBox(THREE, LW, LT, LD, 0.006, 2), o.laptop || '#B9C3D8', { ...o, hi: 0.5, outline: 3.4 }, [0, h + LT / 2, baseZ]);
  part(THREE, lap, roundedBox(THREE, LW - 0.04, 0.004, 0.1, 0.002, 1), '#1E2638', { ...o, hi: 0.2, outline: 0 }, [0, h + LT + 0.001, baseZ + 0.04]);
  part(THREE, lap, roundedBox(THREE, 0.1, 0.003, 0.055, 0.002, 1), '#8E99B0', { ...o, hi: 0.2, outline: 0 }, [0, h + LT + 0.0005, baseZ - 0.075]);
  const lid = new THREE.Group(); lid.position.set(0, h + LT, baseZ + LD / 2 - 0.004); lid.rotation.x = -(o.lidTilt ?? 0.3); // tilted back
  part(THREE, lid, roundedBox(THREE, LW, 0.225, 0.012, 0.006, 2), o.laptop || '#B9C3D8', { ...o, hi: 0.5, outline: 3.4 }, [0, 0.1125, 0]);
  part(THREE, lid, roundedBox(THREE, LW - 0.03, 0.19, 0.003, 0.002, 1), o.screen || '#7FD0FF', { ...o, hi: 0.8, rim: 0, outline: 0 }, [0, 0.118, -0.0065]);
  lap.add(lid); grp.add(lap);
  grp.userData.top = h; grp.userData.keyZ = baseZ + 0.04; grp.userData.keyY = h + LT; grp.userData.depth = D; grp.userData.laptop = lap;
  return finish(grp);
}
