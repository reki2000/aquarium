import * as THREE from 'three/webgpu';
import {
  abs, attribute, float, mix, mx_fractal_noise_float, mx_noise_float,
  normalWorld, positionLocal, positionWorld, pow, smoothstep, step, uv, vec2, vec3,
} from 'three/tsl';

/** Thin film of green algae and young moss on upward faces, 0 to 1. */
function growth(amount: number) {
  const patches = mx_fractal_noise_float(positionWorld.mul(55), 3, 2, 0.55).mul(0.9).add(0.25);
  return smoothstep(-0.1, 0.75, normalWorld.y.mul(0.8).add(patches).sub(0.35)).mul(amount);
}
const ALGAE = vec3(0.035, 0.075, 0.014);

/** Dark filler between the pellets. */
export function createSubstrateMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  m.colorNode = mix(vec3(0.008, 0.006, 0.005), vec3(0.022, 0.017, 0.013), mx_noise_float(positionWorld.mul(700)).mul(0.5).add(0.5));
  return m;
}

/** Fired-clay aqua soil, matte charcoal-brown pellets, and river gravel in warm and grey tones with a wet sheen. */
export function createGranuleMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  const grain = attribute('grain', 'vec2') as any;
  const gravel = step(1, grain.x);
  const id = grain.x.fract();
  const id2 = grain.y;
  const patch = mx_fractal_noise_float(positionWorld.mul(11), 2, 2, 0.5).mul(0.5).add(0.5);
  const grit = mx_noise_float(positionWorld.mul(1900)).mul(0.6).add(mx_noise_float(positionWorld.mul(5200)).mul(0.4)).mul(0.5).add(0.5);
  const base = mix(vec3(0.02, 0.016, 0.012), vec3(0.062, 0.045, 0.031), id.mul(0.65).add(patch.mul(0.35)));
  const tone = mix(base, vec3(0.13, 0.092, 0.06), smoothstep(0.93, 1, id2));
  const warm = mix(vec3(0.125, 0.083, 0.052), vec3(0.27, 0.205, 0.135), id2);
  const grey = mix(vec3(0.065, 0.065, 0.062), vec3(0.19, 0.187, 0.178), id2);
  const quartz = vec3(0.38, 0.36, 0.32);
  const stone = mix(mix(warm, grey, smoothstep(0.52, 0.56, id)), quartz, smoothstep(0.88, 0.91, id));
  // Fine speckles and a few soft bands, as in worn granite and sandstone.
  const speckle = grit.mul(0.55).add(0.62).mul(mx_noise_float(positionWorld.mul(vec3(300, 900, 300)).add(id.mul(50))).mul(0.22).add(1));
  m.roughnessNode = mix(float(0.92), float(0.5), gravel);
  m.colorNode = mix(tone.mul(grit.mul(1.3).add(0.35)), stone.mul(speckle).mul(0.74), gravel).mul(smoothstep(-0.5, 0.85, normalWorld.y).mul(0.85).add(0.15));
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
  m.colorNode = mix(mix(base, vec3(0.3, 0.3, 0.29), veins.mul(0.7)), ALGAE, growth(0.6));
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
  m.colorNode = mix(base, ALGAE, growth(0.55));
  m.roughnessNode = float(0.7).sub(grain.mul(0.25));
  return m;
}
