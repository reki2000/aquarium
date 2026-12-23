import * as THREE from 'three/webgpu';
import {
  abs, atan, cameraPosition, distance, float, hash, instancedBufferAttribute, max, mix, mx_noise_vec3, positionWorld, sin,
  smoothstep, time, uv, varying, vec2, vec3,
} from 'three/tsl';
import { TANK } from '../config';
import { keepBackgroundBuffers, lightShaft, waterParams } from '../materials/water';
import { postParams } from '../post/pipeline';
import type { Terrain } from '../sim/terrain';
import { mulberry32 } from '../util/noise';

/** Lens aperture (m) that sets how large out-of-focus specks grow. */
const APERTURE = 0.0022;
/** Edge of the cube of fine dust that surrounds the point in focus. */
const CLOUD = 0.16;

function instanceData(count: number, fill: (rand: () => number) => [number, number, number, number], seed: number) {
  const rand = mulberry32(seed);
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) data.set(fill(rand), i * 4);
  return instancedBufferAttribute(new THREE.InstancedBufferAttribute(data, 4), 'vec4') as unknown as THREE.Node<'vec4'>;
}

function sprites(name: string, count: number, material: THREE.SpriteNodeMaterial) {
  const sprite = new THREE.Sprite(material);
  sprite.count = count;
  sprite.frustumCulled = false;
  sprite.renderOrder = 1.5;
  sprite.name = name;
  return sprite;
}

function speckMaterial() {
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  m.fog = false;
  keepBackgroundBuffers(m);
  return m;
}

/**
 * Sprites write no depth, so the depth-of-field pass would blur them like whatever is behind them. They are therefore
 * defocused here: a speck off the focal plane spreads to a disc of the lens' blur circle and dims accordingly.
 */
function defocus(pos: any, size: any) {
  const d = distance(cameraPosition, pos);
  const blur = abs(d.div(postParams.focusDistance).sub(1)).mul(APERTURE).mul(postParams.bokeh);
  const scale = size.mul(size).add(blur.mul(blur)).sqrt();
  return { scale, blurred: varying(blur.div(scale)) as any, spread: varying(size.div(scale)) as any, d };
}

/** Fine dust and larger flakes of mulm, lit by the light shafts they drift through. */
function createDust(count: number, near: boolean) {
  const base = instanceData(count, (r) => [r(), r(), r(), r()], near ? 7 : 99);
  const seed = base.w;
  const flake = smoothstep(0.93, 0.94, seed);
  const box = near ? vec3(CLOUD) : vec3(TANK.width, TANK.waterLevel, TANK.depth);
  const home = base.xyz.mul(box);
  const drift = mx_noise_vec3(vec3(home.x.mul(8), home.z.mul(8), time.mul(0.05).add(seed.mul(10)))).mul(near ? 0.008 : 0.016);
  const current = vec3(sin(time.mul(0.07)).mul(0.012), time.mul(-0.0011).mul(seed.add(0.4)), 0);
  const center = near ? postParams.focusPoint : vec3(0, TANK.waterLevel / 2, 0);
  const corner = center.sub(box.mul(0.5));
  // Wrap around the box; the near cloud follows the focus while each speck keeps its place in the tank.
  const pos = home.add(drift).add(current).sub(corner).mod(box).add(corner);

  const size = near
    ? float(0.00011).add(seed.mul(0.00016)).add(flake.mul(0.0003))
    : float(0.0005).add(seed.mul(0.0007)).add(flake.mul(0.0012));
  const { scale, blurred, spread, d } = defocus(pos, size);

  const half = abs(pos.sub(center)).div(box.mul(0.5));
  const border = float(1).sub(smoothstep(0.8, 1, max(half.x, max(half.y, half.z))));
  const inWater = smoothstep(0, 0.004, float(TANK.width / 2).sub(abs(pos.x)))
    .mul(smoothstep(0, 0.004, float(TANK.depth / 2).sub(abs(pos.z))))
    .mul(smoothstep(0, 0.004, float(TANK.waterLevel).sub(pos.y)));
  // Fade right in front of the lens, and drop the fine cloud when the whole tank is in view.
  const lens = smoothstep(0.012, 0.03, d);
  const range = near ? float(1).sub(smoothstep(0.35, 0.7, postParams.focusDistance)) : float(1);
  const twinkle = sin(time.mul(seed.mul(1.6).add(0.5)).add(seed.mul(400))).mul(0.3).add(0.7);
  const light = varying(lightShaft(pos).mul(1.9).add(0.4).mul(pos.y.div(TANK.waterLevel).mul(0.6).add(0.4)).mul(twinkle).mul(border).mul(inWater).mul(lens).mul(range));

  const m = speckMaterial();
  m.positionNode = pos;
  m.scaleNode = scale;
  const q = uv().sub(0.5);
  const ragged = sin(atan(q.y, q.x).mul(3).add(seed.mul(60))).mul(0.12).mul(flake).mul(float(1).sub(blurred));
  const r = q.length().add(ragged);
  // In focus: a soft speck. Defocused: an even disc with a slightly brighter rim, like real lens bokeh.
  const speck = float(1).sub(smoothstep(0.12, 0.5, r));
  const disc = float(1).sub(smoothstep(0.42, 0.5, r)).mul(smoothstep(0.1, 0.46, r).mul(0.5).add(0.6));
  m.colorNode = mix(vec3(0.85, 0.95, 0.88), vec3(0.75, 0.66, 0.45), flake).mul(near ? 5 : 2.6);
  m.opacityNode = mix(speck, disc, blurred).mul(light).mul(max(spread.mul(spread), 0.035)).mul(waterParams.particles).clamp(0, 1);
  return sprites(near ? 'near-dust' : 'dust', count, m);
}

/** Strings of tiny oxygen bubbles released by the plants and the soil. */
function createBubbles(terrain: Terrain) {
  const streams = 9;
  const perStream = 16;
  const rand = mulberry32(31);
  const spots = Array.from({ length: streams }, () => {
    const x = (rand() - 0.5) * (TANK.width - 0.08);
    const z = (rand() - 0.55) * (TANK.depth - 0.06);
    return [x, terrain.surface(x, z), z];
  });
  let i = 0;
  const base = instanceData(streams * perStream, () => {
    const [x, y, z] = spots[Math.floor(i / perStream)];
    return [x, y, z, (i++ % perStream) / perStream + rand() * 0.04];
  }, 5);
  const id = hash(base.x.mul(977).add(base.z.mul(431)));
  const phase = base.w.add(time.mul(id.mul(0.05).add(0.09))).fract();
  const height = float(TANK.waterLevel).sub(base.y);
  const wobble = phase.mul(38).add(id.mul(50));
  const pos = base.xyz.add(vec3(sin(wobble), 0, sin(wobble.mul(0.8).add(1.7))).mul(phase.mul(0.0028))).add(vec3(0, phase.mul(height), 0));
  // Bubbles grow a little on their way up.
  const { scale, blurred, spread, d } = defocus(pos, float(0.0007).add(hash(base.w.mul(811)).mul(0.0007)).mul(phase.mul(0.35).add(0.8)));
  const visible = varying(smoothstep(0, 0.02, phase).mul(float(1).sub(smoothstep(0.985, 1, phase))).mul(smoothstep(0.012, 0.03, d)));

  const m = speckMaterial();
  m.positionNode = pos;
  m.scaleNode = scale;
  const q = uv().sub(0.5);
  const r = q.length().mul(2);
  // Air in water reflects totally near its outline: bright ring, clear middle and a highlight from the lamp.
  const ring = smoothstep(0.55, 0.9, r).mul(float(1).sub(smoothstep(0.92, 1, r))).mul(q.y.mul(0.9).add(0.75));
  const glint = float(1).sub(smoothstep(0.02, 0.13, distance(q, vec2(-0.1, 0.2)))).mul(1.6);
  const disc = float(1).sub(smoothstep(0.88, 1, r)).mul(0.6);
  m.colorNode = vec3(0.9, 1, 0.95);
  m.opacityNode = mix(ring.add(glint), disc, blurred).mul(max(spread, 0.05)).mul(visible).mul(waterParams.particles)
    .mul(smoothstep(0, 0.002, float(TANK.waterLevel).sub(positionWorld.y))).clamp(0, 1);
  return sprites('bubbles', streams * perStream, m);
}

/** Everything that floats: dust throughout the tank, finer dust around the focus, and bubbles. */
export function createSuspendedMatter(count: number, terrain: Terrain): THREE.Group {
  const group = new THREE.Group();
  group.name = 'suspended-matter';
  group.add(createDust(count, false), createDust(Math.round(count * 0.8), true), createBubbles(terrain));
  return group;
}
