import * as THREE from 'three/webgpu';
import {
  abs, bumpMap, float, mix, mx_fractal_noise_float, mx_noise_float,
  hash, instanceIndex, normalWorld, positionLocal, positionWorld, pow, smoothstep, uv, vec2, vec3,
} from 'three/tsl';

/** Dark filler between the pellets. */
export function createSubstrateMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  m.colorNode = mix(vec3(0.008, 0.006, 0.005), vec3(0.022, 0.017, 0.013), mx_noise_float(positionWorld.mul(700)).mul(0.5).add(0.5));
  return m;
}

/** Fired-clay aqua soil: matte charcoal-brown pellets, each with its own tone, dusted with pale fines. */
export function createGranuleMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  const id = hash(instanceIndex);
  const id2 = hash(instanceIndex.add(7919));
  const patch = mx_fractal_noise_float(positionWorld.mul(11), 2, 2, 0.5).mul(0.5).add(0.5);
  const grit = mx_noise_float(positionWorld.mul(1900)).mul(0.6).add(mx_noise_float(positionWorld.mul(5200)).mul(0.4)).mul(0.5).add(0.5);
  const base = mix(vec3(0.02, 0.016, 0.012), vec3(0.062, 0.045, 0.031), id.mul(0.65).add(patch.mul(0.35)));
  const tone = mix(base, vec3(0.13, 0.092, 0.06), smoothstep(0.93, 1, id2));
  m.colorNode = tone.mul(grit.mul(1.3).add(0.35)).mul(smoothstep(-0.5, 0.85, normalWorld.y).mul(0.85).add(0.15));
  m.normalNode = bumpMap(grit, float(0.0005));
  return m;
}

/** Seiryu-style stone: blue-grey with white calcite veins. */
export function createRockMaterial(seed = 0) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0 });
  // positionLocal is in meters (size is baked into the geometry): stones are ~3–9cm.
  const p = positionLocal.add(seed * 13.37);
  const mottling = mx_fractal_noise_float(p.mul(40), 4, 2, 0.5).mul(0.5).add(0.5);
  const warp = mx_noise_float(p.mul(30)).mul(0.25);
  const veinField = abs(mx_noise_float(p.mul(vec3(60, 140, 60)).add(warp)));
  const veins = pow(float(1).sub(veinField), 36);
  const base = mix(vec3(0.065, 0.068, 0.065), vec3(0.17, 0.18, 0.17), mottling);
  m.colorNode = mix(base, vec3(0.3, 0.3, 0.29), veins.mul(0.7));
  const bump = mx_fractal_noise_float(p.mul(260), 3, 2, 0.5).mul(0.5).add(0.5);
  m.normalNode = bumpMap(bump, float(0.08));
  m.roughnessNode = float(0.85).sub(veins.mul(0.2));
  return m;
}

/** Waterlogged driftwood: dark brown, longitudinal grain streaks, slightly slick. */
export function createWoodMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.6, metalness: 0 });
  const st = uv().mul(vec2(60, 4));
  const grain = mx_fractal_noise_float(vec3(st.x, st.y.mul(8), 0), 4, 2, 0.55).mul(0.5).add(0.5);
  const streak = pow(abs(mx_noise_float(vec3(st.x.mul(0.3), st.y.mul(10), 1.7))), 0.5);
  const base = mix(vec3(0.04, 0.023, 0.014), vec3(0.15, 0.087, 0.042), grain.mul(0.7).add(streak.mul(0.3)));
  m.colorNode = base;
  m.normalNode = bumpMap(grain.add(streak), float(0.25));
  m.roughnessNode = float(0.7).sub(grain.mul(0.25));
  return m;
}
