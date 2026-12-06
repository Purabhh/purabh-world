// Performance budget: the numbers the world has to stay inside, per device class.
// The engine's adaptive resolution aims at `frameMs`; the ?perf overlay colors
// each live stat against these limits. When you add a new area or character,
// open the world with ?perf, walk around it, and keep every stat green.
//
// Phone target: a mid-range phone about three years old (iPhone 12, Pixel 6a,
// Galaxy A54). Desktop target: an Intel Iris Xe laptop at 1080p.
//
//   frameMs      median frame time the resolution governor holds (60 fps)
//   frameP95Ms   95th-percentile frame time; above this it feels choppy (30 fps)
//   calls        draw calls per frame, all passes (scene + shadow + post)
//   triangles    triangles drawn per frame, all passes
//   programs     compiled shader programs (each one is a stall the first time)
//   pixelRatio   [min, start, max] render pixel ratio for adaptive resolution
//
// Content rules that keep these numbers down:
//   - A character (player, pet, NPC) is at most 3 meshes, ideally one skinned mesh.
//   - No real PointLight/SpotLight: fake glow with emissive + bloom or sprites.
//   - Anything that never moves goes through bakeStatic (core/bake.js).
//   - New areas load when the player gets close, then get baked (see projects).
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const small = Math.min(screen.width, screen.height) < 820;

export const device = coarse && small ? 'phone' : coarse ? 'tablet' : 'desktop';

const BUDGETS = {
  phone:   { frameMs: 16.7, frameP95Ms: 33, calls: 150, triangles: 300_000, programs: 40, pixelRatio: [0.6, 1.0, 1.5] },
  tablet:  { frameMs: 16.7, frameP95Ms: 33, calls: 200, triangles: 400_000, programs: 40, pixelRatio: [0.6, 1.0, 1.5] },
  desktop: { frameMs: 16.7, frameP95Ms: 33, calls: 250, triangles: 500_000, programs: 50, pixelRatio: [0.6, 1.0, 1.5] },
};

export const budget = BUDGETS[device];
