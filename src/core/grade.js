// The one full-screen pass at the end of the frame. It does three jobs that used
// to be separate passes (OutputPass + a grade pass), plus anti-aliasing:
//   1) FXAA: the composer's buffers have no MSAA, so edges are smoothed here.
//   2) ACES filmic tone map + exposure, then linear -> sRGB (what OutputPass did).
//   3) The color grade: dark tones lean purple, bright tones lean warm,
//      saturation up a notch, corners darken a little.
// setMix(m) follows the day (0) <-> dusk (1) blend from atmosphere.js.
//
// The ACES curve and sRGB transfer match three r162's built-in ones, so the
// image matches what OutputPass produced.
import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 768) },
    uExposure: { value: 1.0 },
    uShadowTint: { value: new THREE.Vector3(0.42, 0.30, 0.62) },
    uShadowAmt: { value: 0.35 },
    uHighTint: { value: new THREE.Vector3(1.0, 0.86, 0.62) },
    uHighAmt: { value: 0.18 },
    uSaturation: { value: 1.18 },
    uVignette: { value: 0.22 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uExposure;
    uniform vec3 uShadowTint, uHighTint;
    uniform float uShadowAmt, uHighAmt, uSaturation, uVignette;
    varying vec2 vUv;

    // Edge detection runs on a compressed luma so bright HDR glows don't swamp it.
    float lumaOf(vec3 c) { float l = dot(c, vec3(0.299, 0.587, 0.114)); return l / (1.0 + l); }

    // Classic FXAA (the 9-tap "console" variant).
    vec3 fxaa(vec2 uv) {
      vec3 rgbNW = texture2D(tDiffuse, uv + vec2(-1.0, -1.0) * uTexel).rgb;
      vec3 rgbNE = texture2D(tDiffuse, uv + vec2( 1.0, -1.0) * uTexel).rgb;
      vec3 rgbSW = texture2D(tDiffuse, uv + vec2(-1.0,  1.0) * uTexel).rgb;
      vec3 rgbSE = texture2D(tDiffuse, uv + vec2( 1.0,  1.0) * uTexel).rgb;
      vec3 rgbM  = texture2D(tDiffuse, uv).rgb;
      float lNW = lumaOf(rgbNW), lNE = lumaOf(rgbNE), lSW = lumaOf(rgbSW), lSE = lumaOf(rgbSE), lM = lumaOf(rgbM);
      float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
      float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
      if (lMax - lMin < max(0.0312, lMax * 0.125)) return rgbM;   // flat area: skip
      vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
      float reduce = max((lNW + lNE + lSW + lSE) * 0.25 * 0.125, 1.0 / 128.0);
      float rcpMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
      dir = clamp(dir * rcpMin, vec2(-8.0), vec2(8.0)) * uTexel;
      vec3 a = 0.5 * (texture2D(tDiffuse, uv + dir * (1.0 / 3.0 - 0.5)).rgb +
                      texture2D(tDiffuse, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
      vec3 b = a * 0.5 + 0.25 * (texture2D(tDiffuse, uv + dir * -0.5).rgb +
                                 texture2D(tDiffuse, uv + dir *  0.5).rgb);
      float lB = lumaOf(b);
      return (lB < lMin || lB > lMax) ? a : b;
    }

    vec3 RRTAndODTFit(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    vec3 acesFilmic(vec3 color) {
      const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color *= uExposure / 0.6;
      color = OUT * RRTAndODTFit(IN * color);
      return clamp(color, 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c) {
      return mix(pow(c, vec3(0.41666)) * 1.055 - vec3(0.055), c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
    }

    void main() {
      vec3 c = toSRGB(acesFilmic(fxaa(vUv)));
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, uSaturation);
      float lo = (1.0 - l) * (1.0 - l);
      // Tint the darks purple, then lift them a touch so shadows stay soft, not black.
      c = mix(c, c * uShadowTint * 1.6, lo * uShadowAmt * 0.6);
      c += uShadowTint * lo * uShadowAmt * 0.18;
      c = mix(c, c * uHighTint * 1.08, l * l * uHighAmt);
      vec2 d = vUv - 0.5;
      c *= 1.0 - uVignette * smoothstep(0.25, 0.75, dot(d, d) * 2.0);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

export function createFinalPass({ exposure = 1 } = {}) {
  const pass = new ShaderPass(FinalShader);
  pass.uniforms.uExposure.value = exposure;
  // The composer hands every pass its size in real pixels; FXAA needs one texel.
  pass.setSize = (w, h) => pass.uniforms.uTexel.value.set(1 / w, 1 / h);
  pass.setMix = (m) => {
    pass.uniforms.uShadowAmt.value = 0.28 + (0.40 - 0.28) * m;
    pass.uniforms.uHighAmt.value = 0.12 + (0.24 - 0.12) * m;
  };
  pass.setMix(1);
  return pass;
}
