// Tree batching: every tree built by voxel.tree() is merged into a few big meshes
// (one per material per map cell), and the wind sway moves into the vertex shader.
//
// Before: 2 draw calls per tree (trunk + canopy) and a JS loop rotating every tree
// group each frame. After: ~1 draw call per canopy color per 48 m cell, one
// uniform update per frame, and off-screen cells are still frustum-culled.
//
// Each vertex carries its tree's base point (aBase), so the shader can lean the
// whole tree from its foot exactly like rotating the old group did. The shadow
// map doesn't sway (static shadow cache), same as before: the lean is too small
// to see in a shadow.
//
// Call batchTrees(scene) after trees are built and before the static bake; call
// it again after trees arrive later (the Projects district). Batched trees stay
// in `swayables` (detached from the scene) with userData.canopySphere and
// userData.leafColor, which the falling leaves use.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { swayables } from '../voxel/voxel.js';

const CELL = 48;
const uSwayTime = { value: 0 };

export function updateTreeSway(t) { uSwayTime.value = t; }

const SWAY_GLSL = /* glsl */`#include <begin_vertex>
  {
    vec3 p = transformed - aBase;
    float ph = aBase.x * 0.5 + aBase.z * 0.5;
    float az = sin(uSwayTime * 1.05 + ph) * 0.05;
    float ax = cos(uSwayTime * 0.9 + ph) * 0.03;
    float cz = cos(az), sz = sin(az), cx = cos(ax), sx = sin(ax);
    p = vec3(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);
    p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
    transformed = p + aBase;
  }`;

const swayMats = new Map(); // source material -> its swaying clone
function swayMaterial(src) {
  if (!swayMats.has(src)) {
    const m = src.clone();
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uSwayTime = uSwayTime;
      shader.vertexShader = 'attribute vec3 aBase;\nuniform float uSwayTime;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', SWAY_GLSL);
    };
    m.customProgramCacheKey = () => 'tree-sway';
    swayMats.set(src, m);
  }
  return swayMats.get(src);
}

const _sphere = new THREE.Sphere();

export function batchTrees(scene) {
  scene.updateMatrixWorld(true);
  const buckets = new Map();
  let trees = 0;
  for (const tr of swayables) {
    if (tr.userData.batched || !tr.parent) continue;
    tr.updateMatrixWorld(true);
    const base = new THREE.Vector3().setFromMatrixPosition(tr.matrixWorld);
    for (const m of tr.children) {
      if (!m.isMesh) continue;
      const geo = m.geometry.clone().applyMatrix4(m.matrixWorld);
      const n = geo.attributes.position.count;
      const b = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { b[i * 3] = base.x; b[i * 3 + 1] = base.y; b[i * 3 + 2] = base.z; }
      geo.setAttribute('aBase', new THREE.BufferAttribute(b, 3));
      const key = `${Math.floor(base.x / CELL)},${Math.floor(base.z / CELL)}|${m.material.uuid}|${m.castShadow}|${m.receiveShadow}`;
      if (!buckets.has(key)) buckets.set(key, { src: m, geos: [] });
      buckets.get(key).geos.push(geo);
      if (m.userData.canopy) {
        if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
        tr.userData.canopySphere = _sphere.copy(m.geometry.boundingSphere).applyMatrix4(m.matrixWorld).clone();
        tr.userData.leafColor = m.material.color.clone();
        m.geometry.dispose(); // canopies are unique per tree; trunks share geometry
      }
    }
    tr.removeFromParent();
    tr.userData.batched = true;
    trees++;
  }
  for (const { src, geos } of buckets.values()) {
    const geo = mergeGeometries(geos);
    if (!geo) { console.warn('[trees] merge failed for a bucket'); continue; }
    geo.computeBoundingSphere();
    geo.boundingSphere.radius += 1; // room for the sway
    const mesh = new THREE.Mesh(geo, swayMaterial(src.material));
    mesh.name = 'trees';
    mesh.castShadow = src.castShadow; mesh.receiveShadow = src.receiveShadow;
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
  }
  return { trees, meshes: buckets.size };
}
