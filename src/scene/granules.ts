import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TANK } from '../config';
import { createGranuleMaterial } from '../materials/hardscape';
import type { Terrain } from '../sim/terrain';
import { SimplexNoise, mulberry32 } from '../util/noise';
import { onDetail } from './detail';

/** Pellets per chunk. Equal sizes let all chunks share one shader; above 1000 three.js uses instance attributes. */
const CHUNK = 1024;

/** Irregular pellet of unit radius. Only the exposed cap is ever visible: the rest is dropped to save triangles. */
function pelletGeometry(detail: number, noise: SimplexNoise) {
  const ball = new THREE.IcosahedronGeometry(1, detail);
  ball.deleteAttribute('normal');
  ball.deleteAttribute('uv');
  const all = ball.attributes.position;
  const cap: number[] = [];
  for (let i = 0; i < all.count; i += 3) {
    if (Math.max(all.getY(i), all.getY(i + 1), all.getY(i + 2)) < -0.1) continue;
    for (let k = i; k < i + 3; k++) cap.push(all.getX(k), all.getY(k), all.getZ(k));
  }
  const geo = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(cap, 3)));
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = 1 + noise.noise3(p.getX(i) * 1.7, p.getY(i) * 1.7, p.getZ(i) * 1.7) * 0.15 + noise.noise3(p.getX(i) * 4, p.getY(i) * 4, p.getZ(i) * 4) * 0.025;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Cut into compact groups by halving along the longer side, each of CHUNK pellets except the last. */
function split(all: THREE.Matrix4[]): THREE.Matrix4[][] {
  if (all.length <= CHUNK) return all.length ? [all] : [];
  const extent = (i: number) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (const m of all) [lo, hi] = [Math.min(lo, m.elements[i]), Math.max(hi, m.elements[i])];
    return hi - lo;
  };
  const axis = extent(12) > extent(14) ? 12 : 14;
  all.sort((a, b) => a.elements[axis] - b.elements[axis]);
  const half = Math.ceil(all.length / CHUNK / 2) * CHUNK;
  return [...split(all.slice(0, half)), ...split(all.slice(half))];
}

/** One mesh per level of detail, sharing the instance data; exactly one of them is visible at a time. */
function createChunk(part: THREE.Matrix4[], levels: THREE.BufferGeometry[], material: THREE.Material, spacing: number, rand: () => number, side?: THREE.Vector3) {
  const bounds = new THREE.Box3();
  const at = new THREE.Vector3();
  for (const m of part) bounds.expandByPoint(at.setFromMatrixPosition(m));
  const sphere = bounds.expandByScalar(spacing).getBoundingSphere(new THREE.Sphere());
  const matrix = new THREE.InstancedBufferAttribute(new Float32Array(CHUNK * 16), 16);
  part.forEach((m, i) => m.toArray(matrix.array, i * 16));
  const grain = new THREE.InstancedBufferAttribute(Float32Array.from({ length: CHUNK * 2 }, rand), 2);
  const meshes = levels.map((level) => {
    const geo = new THREE.BufferGeometry();
    for (const name of ['position', 'normal']) geo.setAttribute(name, level.attributes[name]);
    geo.setIndex(level.index);
    geo.setAttribute('grain', grain);
    const m = new THREE.InstancedMesh(geo, material, CHUNK);
    m.instanceMatrix = matrix;
    m.boundingSphere = sphere;
    m.receiveShadow = true;
    m.name = 'granules';
    return m;
  });
  onDetail((camera, pixels) => {
    // Pellets against a pane can only be seen from beyond it.
    const hidden = side && at.copy(camera).sub(sphere.center).dot(side) < 0;
    const size = pixels(spacing, Math.max(0.01, camera.distanceTo(sphere.center) - sphere.radius));
    const level = size > 13 ? 0 : size > 5 ? 1 : 2;
    meshes.forEach((m, i) => (m.visible = !hidden && i === level));
  });
  return meshes;
}

/**
 * Baked aqua soil: individual fired-clay pellets packed over the slab and against the glass.
 * `spacing` trades density for instance count.
 */
export function createGranules(terrain: Terrain, spacing: number): THREE.Group {
  const rand = mulberry32(2024);
  const noise = new SimplexNoise(31);
  let matrices: THREE.Matrix4[] = [];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const spin = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  /** The cap faces `out`, with a random spin and a slight tilt. */
  const put = (x: number, y: number, z: number, r: number, out = up) => {
    q.setFromUnitVectors(up, out).multiply(spin.setFromEuler(e.set((rand() - 0.5) * 0.5, rand() * 6.3, (rand() - 0.5) * 0.5, 'XZY')));
    matrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(r * (0.9 + rand() * 0.25), r * (0.85 + rand() * 0.2), r * (0.9 + rand() * 0.3))));
  };
  const size = () => spacing * (0.44 + rand() * rand() * 0.3);
  const halfW = TANK.width / 2;
  const halfD = TANK.depth / 2;
  // Hexagonal packing with jitter; the crowns end at the terrain height the shrimp walk on.
  let row = 0;
  for (let z = -halfD + spacing * 0.5; z < halfD - spacing * 0.3; z += spacing * 0.87, row++) {
    for (let x = -halfW + spacing * (row % 2 ? 1 : 0.5); x < halfW - spacing * 0.3; x += spacing) {
      const r = size();
      const px = THREE.MathUtils.clamp(x + (rand() - 0.5) * spacing * 0.5, -halfW + r, halfW - r);
      const pz = THREE.MathUtils.clamp(z + (rand() - 0.5) * spacing * 0.5, -halfD + r, halfD - r);
      if (terrain.surface(px, pz) > terrain.height(px, pz) + 0.006) continue; // under a stone
      put(px, terrain.height(px, pz) - r + (rand() - 0.45) * spacing * 0.3, pz, r);
    }
  }
  const group = new THREE.Group();
  group.name = 'granules';
  const material = createGranuleMaterial();
  const fine = spacing > 0.004 ? 1 : 2;
  const levels = [fine, fine - 1, Math.max(0, fine - 2)].map((detail) => pelletGeometry(detail, noise));
  /** Turn the pellets placed so far into chunks; `side` is the pane they are pressed against. */
  const flush = (side?: THREE.Vector3) => {
    for (const part of split(matrices)) group.add(...createChunk(part, levels, material, spacing, rand, side));
    matrices = [];
  };
  flush();

  // Cross-section seen through the front and side panes.
  const wall = (length: number, out: THREE.Vector3, at: (u: number) => [number, number]) => {
    for (let u = spacing / 2; u < length; u += spacing) {
      const [x, z] = at(u);
      for (let y = terrain.height(x, z) - spacing; y > spacing * 0.3; y -= spacing * 0.62) put(x + (rand() - 0.5) * 0.0008, y + (rand() - 0.5) * spacing * 1.1, z + (rand() - 0.5) * 0.0008, spacing * (0.42 + rand() * 0.3), out);
    }
  };
  const addWall = (length: number, out: THREE.Vector3, at: (u: number) => [number, number]) => {
    wall(length, out, at);
    flush(out);
  };
  addWall(TANK.width, new THREE.Vector3(0, 0, 1), (u) => [u - halfW, halfD - spacing * 0.55]);
  addWall(TANK.depth, new THREE.Vector3(-1, 0, 0), (u) => [-halfW + spacing * 0.55, u - halfD]);
  addWall(TANK.depth, new THREE.Vector3(1, 0, 0), (u) => [halfW - spacing * 0.55, u - halfD]);
  return group;
}
