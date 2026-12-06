# Engine: the 3D mascot and the video renderer

**A procedural, cel-shaded 3D mascot built in three.js, rendered frame by frame into 9:16 reels.**

Rig is the mascot of a fitness Instagram account and of the Rigmo app. Every exercise clip on the account
and every exercise loop in the app is rendered by this code: no 3D software, no keyframe tools, no stock footage.

<p>
  <img src="docs/squat.gif" width="280" alt="Rig doing a bodyweight squat">
  <img src="docs/rig-xray.gif" width="280" alt="Camera orbit with x-ray mode and the lower back highlighted">
</p>

![Six exercises rendered with the same rig](docs/exercises.jpg)

## What it does

- **Procedural body.** The character is sculpted from signed-distance primitives with smooth unions, polygonised
  with surface nets and skinned to a `THREE.Skeleton`. Skin weights are computed from the same primitives
  (2–4 influences per vertex), so joints bend without a modelling tool.
- **Comic look.** Custom 3-step cel shading with a lime rim light and an inverted-hull outline that stays a constant
  width in pixels, at any distance.
- **X-ray and muscle highlights.** `setXray(k)` fades the skin to show the spine and pelvis; `highlight(region, k)`
  lights up lower back, abs, glutes, neck, quads, hamstrings, calves, shoulders or chest.
- **Biomechanics, not tweening.** Exercise loops are driven by a few joint angles (thigh, shin, trunk lean, arms).
  Legs are solved with 2-bone IK onto fixed ankle points and feet are locked flat, so they never slide or sink.
- **Deterministic renderer.** `render.mjs` drives headless Chrome with Puppeteer, seeks the scene to each frame time
  and pipes PNG frames into ffmpeg (H.264, or ProRes 4444 with alpha for compositing). The same input always gives
  the same video, which makes review and re-renders safe.

## Stack

three.js 0.170 · custom GLSL in `MeshToonMaterial`/`ShaderMaterial` · Puppeteer (headless Chrome) · ffmpeg · Node.js

## Run it

Needs Node 18+, Google Chrome and ffmpeg on `PATH`.

```bash
npm install
npm run squat        # out/squat.mp4, a 5 s seamless squat loop
npm run rig-test     # out/rig-test.mp4, orbit + x-ray + squat + stretch
node render.mjs --scene ex-pushup --stills 0,1,2 --out out/stills   # PNG stills
```

If Chrome is not in the default Windows location, set `CHROME_PATH`.

## Layout

| Path | What it is |
| --- | --- |
| `rig/rig.js` | The character: geometry, skeleton, poses, x-ray, highlights (`createRig`, `addRigToScene`) |
| `rig/props.js` | Chair, wall, mat, desk in the same toon style |
| `shots/ex-*.js` | 21 exercise loops (squat, push-up, plank, lunge, bird dog, glute bridge, ...) |
| `shots/pose-lab.js` | URL-driven pose editor for building new poses |
| `scenes/` | Thin wrappers that put a shot on the 1080×1920 stage |
| `render.mjs` | Frame-accurate renderer (stills, MP4, alpha MOV) |

## Notes

The motion in the exercise loops was studied from public exercise demonstrations; no third-party footage or
assets are included in this folder.

## License

MIT (see the root LICENSE)
