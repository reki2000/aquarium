import * as THREE from 'three/webgpu';
import { abs, attribute, clamp, float, hash, instanceIndex, mix, positionLocal, positionWorld, mx_noise_float, sin, smoothstep, time, uv, vec3 } from 'three/tsl';
import { TANK } from '../config';
import type { Terrain } from '../sim/terrain';
import { SimplexNoise, mulberry32 } from '../util/noise';
import { onDetail } from './detail';
import { branchRadius, type Branch } from './hardscape';
import { gravelPath, split } from './layout';

/** Instances per chunk; see granules.ts. */
const CHUNK = 1024;
/** Instances larger than this on screen (px) use the detailed geometry. */
const DETAIL_PIXELS = 60;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Collects leaf surfaces. `reach` (0 at the root, 1 at the top of the plant) drives sway and shading. */
class Foliage {
  private pos: number[] = [];
  private uvs: number[] = [];
  private reach: number[] = [];
  private idx: number[] = [];

  /** Grid over u (root to tip) and s (-0.5 to 0.5 across). */
  sheet(rows: number, cols: number, at: (u: number, s: number) => THREE.Vector3, reach: (u: number) => number = (u) => u) {
    const base = this.pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      for (let k = 0; k <= cols; k++) {
        const p = at(r / rows, k / cols - 0.5);
        this.pos.push(p.x, p.y, p.z);
        this.uvs.push(k / cols, r / rows);
        this.reach.push(reach(r / rows));
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        const a = base + r * (cols + 1) + k;
        const b = a + cols + 1;
        this.idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    return this;
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('reach', new THREE.Float32BufferAttribute(this.reach, 1));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

interface LeafShape {
  arch: number;
  width: (u: number) => number;
  /** Depth of the V-shaped fold along the midrib. */
  fold?: number;
  /** Height of the waves along the margin. */
  ripple?: number;
}

/** Single leaf of unit length along +Y, arching towards +Z. */
const leaf = (rows: number, cols: number, { arch, width, fold = 0, ripple = 0 }: LeafShape) =>
  new Foliage().sheet(rows, cols, (u, s) => V(
    s * width(u),
    u - arch * 0.45 * u ** 3,
    arch * u * u + Math.abs(s) * fold * width(u) + ripple * width(u) * Math.sin(u * 44 + (s > 0 ? 1.3 : 0)) * 4 * s * s,
  )).build();

/** Leaf on a bare stalk: `stalk` is its share of the length, `peak` the widest point of the blade. */
const stalked = (stalk: number, wide: number, peak: number) => (u: number) => {
  const v = (u - stalk) / (1 - stalk);
  if (v <= 0) return 0.03;
  return 0.03 * (1 - v) + wide * Math.sin(Math.PI * v ** (Math.log(0.5) / Math.log(peak))) ** 0.85;
};

/** Rotala: a stem with crossed pairs of small leaves, denser and more upright towards the growing tip. */
function rotalaGeometry(seed: number, fine: boolean) {
  const rand = mulberry32(seed);
  const f = new Foliage();
  const [bx, bz, phase] = [(rand() - 0.5) * 0.16, (rand() - 0.5) * 0.16, rand() * 6];
  const stem = (h: number) => V(bx * h * h + Math.sin(h * 5 + phase) * 0.012 * h, h, bz * h * h);
  for (const turn of fine ? [0, Math.PI / 3, (2 * Math.PI) / 3] : [0]) {
    f.sheet(fine ? 14 : 6, 1, (u, s) => stem(u * 0.97).add(V(Math.cos(turn) * s * 0.011, 0, Math.sin(turn) * s * 0.011)));
  }
  const nodes = 21;
  const m = new THREE.Matrix4();
  for (let i = 1; i <= nodes; i++) {
    const h = 1 - (1 - i / nodes) ** 1.25;
    const top = smooth(0.72, 1, h);
    const size = (0.074 + rand() * 0.02) * (1 - top * 0.45) * (0.75 + 0.25 * smooth(0, 0.2, h));
    const count = 3;
    for (let k = 0; k < count; k++) {
      const yaw = i * 1.1 + (k / count) * Math.PI * 2 + (rand() - 0.5) * 0.5;
      const lean = 1.45 - top * 1.05 + (rand() - 0.5) * 0.35;
      m.makeRotationFromEuler(new THREE.Euler(lean, yaw, 0, 'YXZ')).setPosition(stem(h));
      const width = (u: number) => 0.42 * Math.sin(Math.PI * (0.06 + 0.94 * u) ** 0.8) + 0.04;
      f.sheet(fine ? 4 : 2, fine ? 2 : 1, (u, s) => V(s * width(u), u, 0.28 * u * u + Math.abs(s) * 0.12).multiplyScalar(size).applyMatrix4(m), (u) => Math.min(1, h + u * 0.03));
    }
  }
  return f.build();
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Feathery moss frond: a stem with paired leaflets. */
function mossGeometry(pairs: number) {
  const f = new Foliage();
  const spine = (u: number) => V(0, u, 0.3 * u * u);
  f.sheet(pairs > 4 ? 3 : 1, 1, (u, s) => spine(u * 1.08).add(V(s * 0.09 * (1.1 - u), 0, 0)));
  for (let i = 0; i < pairs; i++) {
    const h = i / pairs;
    const reach = 0.2 * Math.sin(0.5 + h * 2.3);
    for (const side of [-1, 1]) {
      const root = spine(h);
      const w = 0.95 / pairs;
      f.sheet(1, 1, (u, s) => root.clone().add(V(side * reach * u, u * 0.14 + (s + 0.5) * w * (1 - u * 0.85), 0.05 * u)), (u) => Math.min(1, h + u * 0.1));
    }
  }
  return f.build();
}

interface LeafLook {
  dark: [number, number, number];
  light: [number, number, number];
  /** Color of the young growth at the top. */
  young?: [number, number, number];
  /** Tip displacement in meters. */
  sway: number;
  roughness?: number;
  /** Number of side veins on broad leaves. */
  veins?: number;
  /** Brightness at the shaded root. */
  shade?: number;
}

/** Thin leaves glow when lit from behind. */
function leafMaterial({ dark, light, young, sway, roughness = 0.42, veins = 0, shade = 0.4 }: LeafLook) {
  const m = new THREE.MeshSSSNodeMaterial({ roughness, metalness: 0, side: THREE.DoubleSide });
  m.specularIntensity = 0.5;
  const id = hash(instanceIndex);
  const u = uv().y;
  const reach = attribute('reach', 'float') as any;
  const across = abs(uv().x.sub(0.5));
  let vein: any = smoothstep(0.1, 0.0, across).mul(0.25);
  if (veins) {
    // Side veins leave the midrib at an angle and curve towards the tip.
    const line = abs(sin(u.sub(across.mul(0.32)).mul(veins * Math.PI)));
    vein = smoothstep(0.045, 0, across).mul(0.45).add(smoothstep(0.22, 0, line).mul(0.16));
  }
  const mottling = mx_noise_float(positionWorld.mul(160)).mul(0.12);
  let tone: any = mix(vec3(...dark), vec3(...light), id.mul(0.55).add(u.mul(0.35)).add(vein).add(mottling).clamp(0, 1));
  if (young) tone = mix(tone, vec3(...young), smoothstep(0.66, 1.05, reach.add(id.mul(0.3).sub(0.15))) as any);
  // Old leaves yellow from the tip.
  else tone = mix(tone, vec3(0.2, 0.15, 0.03), smoothstep(0.86, 1, hash(instanceIndex.add(311))).mul(smoothstep(0.35, 1, u)).mul(0.6));
  // Little light gets down between the stems.
  const color = tone.mul(mix(float(shade), float(1), smoothstep(0, 0.5, reach)));
  m.colorNode = color;
  m.thicknessColorNode = color.mul(vec3(1.5, 1.7, 0.7));
  m.thicknessAttenuationNode = float(0.9);
  m.thicknessAmbientNode = float(0.06);
  m.thicknessPowerNode = float(1.8);
  m.thicknessScaleNode = float(1.2);
  // The filter current: swells that roll through the tank, and each leaf's own flutter, both running up the plant.
  const phase: any = positionLocal.x.mul(9).add(positionLocal.z.mul(6));
  const lag = reach.mul(1.3);
  const swell = sin(time.mul(0.95).sub(phase).sub(lag)).mul(sin(time.mul(0.23).sub(phase.mul(0.4))).mul(0.3).add(0.7));
  const flutter = sin(time.mul(id.mul(0.9).add(1.7)).add(id.mul(40)).sub(lag.mul(1.6)));
  const pull = reach.mul(reach).mul(sway);
  const bend: any = pull.mul(swell.add(flutter.mul(0.35)).add(0.25));
  const cross: any = pull.mul(sin(time.mul(0.71).add(id.mul(25)).sub(lag)).mul(0.4).add(swell.mul(0.25)));
  // Leaves that reach the glass or the surface lie against it, each at its own small distance.
  const gap = id.mul(0.005).add(0.0015);
  const room = vec3(TANK.width / 2, TANK.waterLevel, TANK.depth / 2).sub(gap);
  m.positionNode = clamp(positionLocal.add(vec3(bend, abs(bend).mul(-0.2), cross)), vec3(room.x.negate(), 0, room.z.negate()), room);
  return m;
}

/** Points of the plants worth a close look, for the cinema camera. */
export interface Sights {
  anubias: THREE.Vector3;
  moss: THREE.Vector3;
}

/**
 * Five species, from back to front: Vallisneria, Rotala, Cryptocoryne, Anubias on the wood and hairgrass.
 * Willow moss covers wood, stones and the edges of the lawn. `density` scales the number of leaves.
 */
export function createPlants(terrain: Terrain, wood: Branch[], density: number): { group: THREE.Group; sights: Sights } {
  const group = new THREE.Group();
  group.name = 'plants';
  const rand = mulberry32(77);
  const noise = new SimplexNoise(19);
  const between = (a: number, b: number) => a + rand() * (b - a);

  /** Chunks of instances that are culled and simplified independently. `size` (m) decides when they are simplified. */
  const plant = (name: string, levels: [THREE.BufferGeometry, THREE.BufferGeometry], material: THREE.Material, matrices: THREE.Matrix4[], size: number, margin: number, shadow: boolean) => {
    for (const part of split(matrices.map((matrix) => ({ matrix })), CHUNK)) {
      const data = new THREE.InstancedBufferAttribute(new Float32Array(CHUNK * 16), 16);
      const bounds = new THREE.Box3();
      part.forEach(({ matrix }, i) => {
        matrix.toArray(data.array, i * 16);
        bounds.expandByPoint(V(0, 0, 0).setFromMatrixPosition(matrix));
      });
      const sphere = bounds.expandByScalar(margin).getBoundingSphere(new THREE.Sphere());
      const meshes = levels.map((geometry) => {
        const m = new THREE.InstancedMesh(geometry, material, CHUNK);
        m.instanceMatrix = data;
        m.count = part.length;
        m.boundingSphere = sphere;
        m.castShadow = shadow;
        m.receiveShadow = true;
        m.name = name;
        group.add(m);
        return m;
      });
      onDetail((camera, pixels) => {
        const near = pixels(size, Math.max(0.01, camera.distanceTo(sphere.center) - sphere.radius)) > DETAIL_PIXELS;
        meshes[0].visible = near;
        meshes[1].visible = !near;
      });
    }
  };

  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  const place = (x: number, y: number, z: number, yaw: number, lean: number, w: number, h: number) =>
    new THREE.Matrix4().compose(V(x, y, z), q.setFromEuler(e.set(lean, yaw, 0)), V(w, h, h));
  const inTank = (x: number, z: number, gap: number) => Math.abs(x) < TANK.width / 2 - gap && Math.abs(z) < TANK.depth / 2 - gap;
  /** Bare soil: not under a stone, in the wood or on the gravel. */
  const free = (x: number, z: number, gap = 0.004) =>
    inTank(x, z, gap) && terrain.surface(x, z) < terrain.height(x, z) + 0.002 && gravelPath(x, z) < 0
    && !terrain.obstacles.some((o) => Math.hypot(x - o.x, z - o.z) < o.radius);
  /** Yaw of a leaf that leans into the open water rather than against the nearest panes. */
  const inward = (x: number, z: number) => {
    let [dx, dz] = [rand() - 0.5, rand() - 0.5];
    if (TANK.width / 2 - Math.abs(x) < 0.07) dx = -Math.sign(x) * Math.abs(dx);
    if (TANK.depth / 2 - Math.abs(z) < 0.05) dz = -Math.sign(z) * Math.abs(dz);
    return Math.atan2(dx, dz);
  };
  const count = (n: number) => Math.round(n * density);

  // Vallisneria: rosettes of long ribbons that fill the back corners and thin out along the back pane.
  const ribbons: THREE.Matrix4[] = [];
  for (let i = 0; i < count(74); i++) {
    const right = i % 2 === 0;
    const spread = rand() ** 1.5;
    const x = right ? 0.28 - spread * 0.12 : -0.28 + spread * 0.13;
    const z = -0.14 + rand() * (0.075 - spread * 0.05);
    if (!free(x, z, 0.008)) continue;
    const leaves = 6 + Math.floor(rand() * 5);
    for (let k = 0; k < leaves; k++) ribbons.push(place(x, terrain.height(x, z) - 0.003, z, inward(x, z), between(0.02, 0.14), between(0.0042, 0.0074), between(0.13, 0.27)));
  }
  const ribbon: LeafShape = { arch: 0.16, fold: 0.05, width: (u) => Math.min(1, 0.55 + u * 2) * Math.sqrt(Math.max(0, 1 - u ** 6)) + 0.02 };
  plant('vallisneria', [leaf(18, 2, ribbon), leaf(9, 1, ribbon)], leafMaterial({ dark: [0.025, 0.075, 0.012], light: [0.1, 0.2, 0.03], sway: 0.036 }), ribbons, 0.05, 0.28, true);

  // Rotala: dense bushes of stems along the back, taller towards the pane, with pink tips under the lamp.
  const stems: THREE.Matrix4[][] = [[], [], []];
  const bushes = [
    { x: -0.105, z: -0.108, rx: 0.062, rz: 0.03, h: 0.135 },
    { x: 0.045, z: -0.12, rx: 0.055, rz: 0.022, h: 0.17 },
    { x: 0.142, z: -0.112, rx: 0.045, rz: 0.028, h: 0.145 },
  ];
  for (const b of bushes) {
    for (let i = 0; i < count(140); i++) {
      const [a, d] = [rand() * 6.3, Math.sqrt(rand())];
      const [x, z] = [b.x + Math.cos(a) * d * b.rx, b.z + Math.sin(a) * d * b.rz];
      if (!free(x, z, 0.008)) continue;
      const h = b.h * (1.08 - 0.4 * d * d) * (1 - (z - b.z) * 6) * between(0.85, 1.1);
      stems[i % 3].push(place(x, terrain.height(x, z) - 0.004, z, inward(x, z), between(0, 0.13), h, h));
    }
  }
  const rotala = leafMaterial({ dark: [0.04, 0.11, 0.016], light: [0.14, 0.26, 0.04], young: [0.34, 0.15, 0.075], sway: 0.019, shade: 0.4 });
  stems.forEach((s, i) => plant('rotala', [rotalaGeometry(7 + i, true), rotalaGeometry(7 + i, false)], rotala, s, 0.012, 0.2, true));

  // Cryptocoryne: rosettes of wavy bronze-green leaves in the shade of wood and stones.
  const crypts: THREE.Matrix4[] = [];
  const rosettes: [number, number, number][] = [
    [-0.27, -0.035, 0.082], [-0.236, -0.062, 0.07], [-0.185, -0.045, 0.078], [-0.135, -0.05, 0.06], [-0.28, 0.02, 0.055],
    [0.272, -0.03, 0.08], [0.242, -0.052, 0.07], [0.25, 0.0, 0.055], [0.165, 0.048, 0.055], [0.118, 0.048, 0.045], [0.032, -0.075, 0.055],
  ];
  for (const [x, z, size] of rosettes) {
    if (!free(x, z, 0.012)) continue;
    const leaves = Math.round(18 * (0.4 + density * 0.6));
    for (let k = 0; k < leaves; k++) {
      // Outer leaves are older, larger and lie flatter.
      const age = k / leaves;
      const l = size * (0.55 + 0.5 * age) * between(0.85, 1.15);
      crypts.push(place(x + (rand() - 0.5) * 0.008, terrain.height(x, z) - 0.003, z + (rand() - 0.5) * 0.008, k * 2.4 + rand() * 0.5, 0.1 + age * 0.42 + rand() * 0.15, l, l));
    }
  }
  const lance: LeafShape = { arch: 0.42, fold: 0.22, ripple: 0.08, width: stalked(0.34, 0.21, 0.42) };
  plant('cryptocoryne', [leaf(30, 6, lance), leaf(9, 2, { ...lance, ripple: 0 })], leafMaterial({ dark: [0.042, 0.082, 0.016], light: [0.135, 0.2, 0.042], sway: 0.009, veins: 13, shade: 0.35, roughness: 0.38 }), crypts, 0.045, 0.1, true);

  // Anubias: leathery round leaves whose rootstock clings to the wood.
  const anubias: THREE.Matrix4[] = [];
  const sights: Sights = { anubias: V(0, 0, 0), moss: V(0, 0, 0) };
  const [trunk, , , arm, , low] = wood;
  const cling = (b: Branch, u: number, turn: number) => {
    const at = b.curve.getPointAt(u);
    const along = b.curve.getTangentAt(u);
    const out = V(0, 1, 0).addScaledVector(along, -along.y).normalize().applyAxisAngle(along, turn);
    return { at: at.addScaledVector(out, branchRadius(b, u) * 0.92), along, out };
  };
  const clumps: [Branch, number, number, number][] = [[trunk, 0.2, 0.75, 0.05], [trunk, 0.34, 0.5, 0.045], [trunk, 0.5, 0.35, 0.042], [arm, 0.42, 0.2, 0.034], [low, 0.3, -0.55, 0.042], [low, 0.5, -0.3, 0.036], [trunk, 0.1, 0.8, 0.046]];
  clumps.forEach(([b, u, turn, size], c) => {
    const { at, along, out } = cling(b, u, turn);
    if (c === 1) sights.anubias.copy(at).addScaledVector(out, size * 0.4);
    const leaves = Math.round(13 * (0.5 + density * 0.5));
    for (let k = 0; k < leaves; k++) {
      const l = size * between(0.62, 1.1);
      const a = k * 2.4 + rand() * 0.6;
      const tilt = 0.2 + 0.75 * Math.sqrt(k / leaves);
      const side = V(0, 0, 0).crossVectors(out, along).normalize();
      const y = out.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(along, Math.cos(a) * Math.sin(tilt)).addScaledVector(side, Math.sin(a) * Math.sin(tilt)).normalize();
      anubias.push(basis(at.clone().addScaledVector(along, (k / leaves - 0.5) * 0.02), y, outward(y, out), l, l));
    }
  });
  const round: LeafShape = { arch: 0.6, fold: 0.16, ripple: 0.018, width: stalked(0.36, 0.4, 0.42) };
  plant('anubias', [leaf(22, 6, round), leaf(8, 2, round)], leafMaterial({ dark: [0.016, 0.058, 0.01], light: [0.062, 0.15, 0.022], sway: 0.0032, veins: 15, roughness: 0.28, shade: 0.5 }), anubias, 0.03, 0.06, true);

  // Hairgrass: a short lawn on both sides of the gravel path, thinning towards the shaded middle.
  const grass: THREE.Matrix4[] = [];
  for (let i = 0; i < count(60000); i++) {
    const x = between(-0.297, 0.297);
    const z = between(-0.07, 0.147);
    const cover = smooth(-0.04, 0.05, z) * 0.95 + noise.fbm2(x * 16, z * 16, 2) * 0.55;
    if (rand() > cover || !free(x, z, 0.003)) continue;
    const edge = smooth(0, 0.018, -gravelPath(x, z));
    const h = between(0.0065, 0.0125) * (0.6 + 0.4 * edge) * (1 + 0.25 * noise.noise2(x * 30, z * 30));
    grass.push(place(x, terrain.height(x, z) - 0.002, z, rand() * 6.3, rand() * 0.45, between(0.0007, 0.0011), h));
  }
  const blade: LeafShape = { arch: 0.35, fold: 0.3, width: (u) => 1 - u * 0.75 };
  plant('hairgrass', [leaf(5, 2, blade), leaf(2, 1, blade)], leafMaterial({ dark: [0.024, 0.072, 0.01], light: [0.11, 0.21, 0.03], sway: 0.0034, shade: 0.3 }), grass, 0.012, 0.02, false);

  // Willow moss: overlapping fronds that grow outwards and droop.
  const moss: THREE.Matrix4[] = [];
  const frond = (at: THREE.Vector3, out: THREE.Vector3, h: number) => {
    const y = out.clone().add(V(rand() - 0.5, rand() * 0.6 - 0.35, rand() - 0.5).multiplyScalar(1.9)).normalize();
    moss.push(basis(at, y, V(rand() - 0.5, -1, rand() - 0.5), h * 1.1, h));
  };
  wood.forEach((b, k) => {
    const length = b.curve.getLength();
    const n = count(length * (b.r0 > 0.004 ? 26000 : 9000));
    for (let i = 0; i < n; i++) {
      const u = rand() * 0.96;
      // Mostly on the upper side, in cushions that leave stretches of bark bare.
      const turn = (rand() + rand() - 1) * 2;
      const cover = noise.fbm2(u * length * 32 + k * 9, turn * 0.6, 2) * 1.2 + 0.42 - Math.abs(turn) * 0.22;
      if (rand() > cover) continue;
      const { at, out } = cling(b, u, turn);
      if (at.y < terrain.height(at.x, at.z)) continue;
      frond(at, out, between(0.004, 0.0085) * (0.6 + Math.min(0.6, cover)));
    }
  });
  sights.moss.copy(cling(trunk, 0.66, 0).at);
  const normal = V(0, 0, 0);
  for (let i = 0; i < count(150000); i++) {
    const [x, z] = [between(-0.29, 0.29), between(-0.14, 0.14)];
    const y = terrain.surface(x, z);
    const lift = y - terrain.height(x, z);
    const patch = noise.fbm2(x * 26 + 40, z * 26, 3);
    if (lift > 0.003) {
      // Caps on the stones, also creeping up from their feet.
      terrain.surfaceNormal(x, z, normal);
      const cover = smooth(0.02, 0.4, patch * 1.3 + smooth(0.35, 0.9, normal.y) * 0.4 - 0.12 + smooth(0.014, 0.003, lift) * 0.3);
      if (rand() < cover) frond(V(x, y - 0.0005, z), normal, between(0.003, 0.0055) * (0.6 + 0.4 * cover));
    } else if (i % 3 === 0 && z < 0.05 && gravelPath(x, z) < -0.002 && rand() < patch * 1.4 - 0.12 + smooth(0.02, -0.05, z) * 0.1) {
      frond(V(x, y - 0.001, z), V(0, 1, 0), between(0.004, 0.008));
    }
  }
  plant('willow-moss', [mossGeometry(8), mossGeometry(4)], leafMaterial({ dark: [0.016, 0.058, 0.008], light: [0.085, 0.185, 0.024], sway: 0.0024, shade: 0.35 }), moss, 0.013, 0.01, false);
  return { group, sights };
}

/** Leaves face away from the plant: +Z (the arching side) points outwards and down. */
const outward = (y: THREE.Vector3, up: THREE.Vector3) => y.clone().addScaledVector(up, -1.2);

/** Instance growing along `y` and arching towards `z`. */
function basis(at: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3, w: number, h: number) {
  const x = V(0, 0, 0).crossVectors(y, z).normalize();
  return new THREE.Matrix4().makeBasis(x, y, V(0, 0, 0).crossVectors(x, y)).scale(V(w, h, h)).setPosition(at);
}
