// The engine: renderer, scene, camera, lights, resize, and a frame loop with a
// simple onUpdate(fn) registry. Returns a context other modules build into.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { palette } from './constants.js';
import { createShadowCache } from './shadowCache.js';
import { createFinalPass } from './grade.js';
import { budget, device } from './budget.js';
import { createPerfOverlay } from './perfOverlay.js';

// A clear blue-white vertical sky gradient, baked once into a canvas texture.
function makeSkyTexture() {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0.0, '#bcdcf2');   // zenith — clear light blue
  grd.addColorStop(0.55, '#d6ebf6');  // mid sky
  grd.addColorStop(1.0, '#eef5fb');   // horizon — blueish white
  g.fillStyle = grd;
  g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createEngine(mount) {
  // Perf (Dec 2026 pass): see core/budget.js for the numbers we hold to.
  //   - Resolution adapts while running: the pixel ratio starts at the budget's
  //     start value and steps between [min, max] to hold ~60 fps (governor below).
  //   - The composer's buffers have no MSAA, so the canvas has none either; the
  //     final pass (grade.js) does FXAA instead.
  //   - Shadow map is 1024 with plain PCF; PCFSoft at 2048 was ~4x the shadow cost.
  //   - `?quality=low` (or a frame rate that stays bad at the lowest resolution)
  //     turns shadows + bloom off. `?quality=high` pins the max pixel ratio.
  //   - `?pr=1.25` pins a pixel ratio, `?perf` shows the live stats overlay.
  const SHADOW = 1024;
  const params = new URLSearchParams(location.search);
  const forcedQuality = params.get('quality'); // 'low' | 'high' | null (auto)
  const forcedPr = parseFloat(params.get('pr'));
  const [PR_MIN, PR_START, PR_CAP] = budget.pixelRatio;
  const PR_MAX = Math.max(PR_MIN, Math.min(window.devicePixelRatio || 1, PR_CAP));
  let pixelRatio = forcedPr > 0 ? forcedPr : forcedQuality === 'high' ? PR_MAX : Math.min(PR_START, PR_MAX);

  // powerPreference matters: without it, some browsers (Opera, Firefox, and
  // Chrome under battery saver) default a multi-GPU laptop to its weak
  // integrated chip instead of the discrete one, even on the same hardware
  // where another browser picks the fast GPU automatically. Asking explicitly
  // fixes the "runs fine in Chrome, chugs in Opera" gap.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Tone mapping happens once, in the final pass (exposure 1.12 there). Every
  // scene draw goes into the composer's buffers, never straight to the screen.
  renderer.toneMapping = THREE.NoToneMapping;
  // Count draw calls across every pass of a frame, not just the last one.
  renderer.info.autoReset = false;
  mount.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = makeSkyTexture();
  scene.fog = new THREE.Fog(palette.worldSkyHaze, 150, 430);

  // A small PMREM env map so opted-in metallic materials (e.g. the gold LeaseLink
  // kiosk) get real reflections. We deliberately do NOT set scene.environment, so
  // only materials that set material.envMap react — the rest of the world is
  // unchanged and keeps its flat dusk look.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1400);
  camera.position.set(0, 20, 30);

  // Soft sunny lighting.
  const hemi = new THREE.HemisphereLight(palette.worldSkyLight, 0x6a4a8a, 0.95);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff4e0, 1.15);
  sun.position.set(70, 110, 50);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW, SHADOW);
  const s = 170;
  sun.shadow.camera.left = -s; sun.shadow.camera.right = s;
  sun.shadow.camera.top = s; sun.shadow.camera.bottom = -s;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 420;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  scene.add(sun.target);
  // Static casters are cached; only moving ones redraw into the map each frame.
  const shadows = createShadowCache(renderer, scene, camera, sun);

  // --- post-processing: scene -> bloom (emissive things glow: trophy, lanterns,
  // fireflies, the Skills constellation) -> one final pass that does FXAA, the
  // ACES tone map + sRGB, and the painted color grade (see grade.js). ---
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // strength, radius, threshold — threshold keeps the bloom on bright/emissive bits.
  const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.85, 0.5, 0.6);
  composer.addPass(bloom);
  // Painted look: purple shadows, warm highlights. Follows day/dusk via setMix.
  const grade = createFinalPass({ exposure: 1.12 });
  composer.addPass(grade);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(window.innerWidth, window.innerHeight);

  function setPixelRatio(pr) {
    pixelRatio = Math.round(pr * 100) / 100;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(window.innerWidth, window.innerHeight);
  }

  const updates = [];
  function onUpdate(fn) { updates.push(fn); return fn; }

  // --- adaptive quality: shadows + bloom are the two big optional costs. -----
  let lowQuality = false;
  function setLowQuality() {
    if (lowQuality) return;
    lowQuality = true;
    renderer.shadowMap.enabled = false;
    bloom.enabled = false;
    // Materials compiled with shadow code need a recompile to drop it.
    scene.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
    console.info('[PW] low-quality mode: shadows + bloom off');
  }
  // Some browser configs (locked-down corporate installs, certain sandboxed
  // or remote setups) can't reach a real GPU at all and fall back to a
  // software rasterizer (SwiftShader / llvmpipe). That's 10-50x slower than
  // any dedicated or integrated GPU, so don't make it sit through 3 seconds
  // of a slideshow before we notice — drop straight to low quality.
  let softwareRenderer = false;
  try {
    const dbg = renderer.getContext().getExtension('WEBGL_debug_renderer_info');
    const info = dbg ? renderer.getContext().getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
    softwareRenderer = /swiftshader|llvmpipe|software|microsoft basic render/i.test(info || '');
  } catch {}

  if (forcedQuality === 'low' || softwareRenderer) setLowQuality();

  // --- frame stats: the last 120 frame times, for the governor and ?perf ------
  const FRAMES = 120;
  const frameMs = new Float32Array(FRAMES);
  let frameIdx = 0, frameCount = 0;
  function recordFrame(rawDt) {
    frameMs[frameIdx] = rawDt * 1000;
    frameIdx = (frameIdx + 1) % FRAMES;
    frameCount = Math.min(frameCount + 1, FRAMES);
  }
  function stats() {
    const a = Array.from(frameMs.subarray(0, frameCount)).sort((x, y) => x - y);
    const pick = (q) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * q))] : 0);
    const p50 = pick(0.5);
    return {
      device, fps: p50 ? 1000 / p50 : 0, p50, p95: pick(0.95),
      calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      programs: renderer.info.programs.length, pixelRatio, lowQuality,
      bloom: bloom.enabled, budget,
    };
  }

  // --- adaptive resolution ----------------------------------------------------
  // Every ~1s window: if the average frame is slow, lower the pixel ratio; after
  // a few smooth windows, raise it again. Two safety rules:
  //   - If a drop didn't make frames faster, resolution isn't the bottleneck
  //     (CPU-bound, or a phone in low-power mode capping at 30 fps): undo it and
  //     stop dropping, so the world doesn't go blurry for nothing.
  //   - If a raise made things slow again, that level becomes the ceiling.
  // Only when it's still bad at the lowest resolution do shadows + bloom go.
  const AUTO = !(forcedPr > 0) && forcedQuality !== 'high';
  const SLOW = budget.frameMs * 1.2, SMOOTH = budget.frameMs * 1.05;
  // Each window is judged by its MEDIAN frame, not the average: a few one-off
  // stalls (a shader compiling, a GLB landing, a card opening) must not read as
  // "this device is slow" and drop the resolution or the shadows for good.
  const gov = { warm: 0, t: 0, win: [], smooth: 0, bad: 0, ceiling: PR_MAX, lastAvg: 0, lastAction: null, stuck: false };
  function govern(rawDt) {
    if (!AUTO) return;
    if (gov.warm < 30) { gov.warm++; return; }   // skip shader-compile hitching
    if (rawDt >= 0.1) return;                    // tab was hidden / stalled
    gov.t += rawDt; gov.win.push(rawDt);
    if (gov.t < 1) return;
    gov.win.sort((a, b) => a - b);
    const avg = gov.win[gov.win.length >> 1] * 1000;
    gov.t = 0; gov.win.length = 0;
    const action = gov.lastAction; gov.lastAction = null;
    if (action && action.kind === 'drop' && avg > gov.lastAvg * 0.92) {
      setPixelRatio(action.from); gov.stuck = true;                 // drop didn't help: undo
    } else if (action && action.kind === 'raise' && avg > SLOW) {
      setPixelRatio(action.from); gov.ceiling = action.from;        // raise hurt: cap here
    } else if (avg > SLOW) {
      gov.smooth = 0;
      if (!(avg > budget.frameP95Ms * 1.1)) gov.bad = 0;
      if (!gov.stuck && pixelRatio > PR_MIN + 0.01) {
        const from = pixelRatio;
        setPixelRatio(Math.max(PR_MIN, pixelRatio - (avg > 30 ? 0.2 : 0.1)));
        gov.lastAction = { kind: 'drop', from };
      } else if (avg > budget.frameP95Ms * 1.1 && ++gov.bad >= 3) {
        setLowQuality();
      }
    } else if (avg < SMOOTH) {
      gov.bad = 0;
      if (++gov.smooth >= 3 && pixelRatio < gov.ceiling - 0.01) {
        const from = pixelRatio;
        setPixelRatio(Math.min(gov.ceiling, pixelRatio + 0.1));
        gov.lastAction = { kind: 'raise', from };
        gov.smooth = 0;
      }
    }
    gov.lastAvg = avg;
  }

  const clock = new THREE.Clock();
  let running = false;
  function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    const rawDt = clock.getDelta();
    const dt = Math.min(rawDt, 0.05);
    const t = clock.elapsedTime;
    for (const fn of updates) fn(dt, t);
    renderFrame();
    recordFrame(rawDt);
    govern(rawDt);
  }
  function renderFrame() {
    renderer.info.reset();
    // Bloom at strength 0 (daytime) still costs a full blur chain; skip it.
    bloom.enabled = !lowQuality && bloom.strength > 0.01;
    shadows.update();
    composer.render();
  }
  function start() { if (running) return; running = true; clock.start(); loop(); }
  function stop() { running = false; }

  // Compile every material's shader up front (behind the loading screen) so the
  // first frames don't stall. Programs are keyed by render target, so compile
  // against the composer's buffer: that is where the scene is actually drawn.
  // Hidden objects count too: three skips invisible ones, and the player, Raja,
  // fireflies etc. are hidden on the home screen, so without this their shaders
  // compiled the moment you entered the world (a visible stall on phones).
  async function compile() {
    const shown = [];
    scene.traverse((o) => { if (!o.visible) { o.visible = true; shown.push(o); } });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(composer.readBuffer);
    let pending = null;
    // compileAsync creates every program synchronously, then waits for the
    // driver; restore visibility right away so nothing hidden can be drawn.
    try { pending = renderer.compileAsync(scene, camera); } catch (e) { console.warn('[PW] precompile skipped:', e); }
    renderer.setRenderTarget(prev);
    for (const o of shown) o.visible = false;
    try { await pending; } catch (e) { console.warn('[PW] precompile skipped:', e); }
  }

  if (params.has('perf')) createPerfOverlay(stats);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    setPixelRatio(pixelRatio);
  });

  return { THREE, scene, camera, renderer, composer, bloom, grade, onUpdate, start, stop, clock, sun, hemi, envMap, setLowQuality, renderFrame, compile, stats, setPixelRatio, invalidateShadows: shadows.invalidate, get lowQuality() { return lowQuality; } };
}
