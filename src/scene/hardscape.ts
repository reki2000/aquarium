import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TANK } from '../config';
import { createRockMaterial, createSubstrateMaterial, createWoodMaterial } from '../materials/hardscape';
import type { Terrain } from '../sim/terrain';
import { createGranules } from './granules';
import { SimplexNoise, mulberry32 } from '../util/noise';

/** The slab only fills the gaps between the granules lying on top of it. */
const SOIL_INSET = 0.0022;

/** Closed substrate slab: heightfield top + side skirts visible through the glass. */
function createSubstrate(terrain: Terrain): THREE.Mesh {
  const nx = 180;
  const nz = 90;
  // Stay behind the pellets that press against the glass.
  const W = TANK.width - 0.005;
  const D = TANK.depth - 0.005;
  const pos: number[] = [];
  const idx: number[] = [];
  const at = (i: number, k: number) => [-W / 2 + (W * i) / nx, -D / 2 + (D * k) / nz] as const;

  for (let k = 0; k <= nz; k++) {
    for (let i = 0; i <= nx; i++) {
      const [x, z] = at(i, k);
      pos.push(x, terrain.height(x, z) - SOIL_INSET, z);
    }
  }
  for (let k = 0; k < nz; k++) {
    for (let i = 0; i < nx; i++) {
      const a = k * (nx + 1) + i;
      const b = a + 1;
      const c = a + nx + 1;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Skirts along the four glass walls, down to the tank floor.
  const skirt = (edge: [number, number][], flip: boolean) => {
    const base = pos.length / 3;
    for (const [x, z] of edge) {
      pos.push(x, terrain.height(x, z) - SOIL_INSET, z);
      pos.push(x, 0, z);
    }
    for (let s = 0; s < edge.length - 1; s++) {
      const a = base + s * 2;
      const [t0, b0, t1, b1] = [a, a + 1, a + 2, a + 3];
      if (flip) idx.push(t0, t1, b0, t1, b1, b0);
      else idx.push(t0, b0, t1, t1, b0, b1);
    }
  };
  const front: [number, number][] = [];
  const back: [number, number][] = [];
  for (let i = 0; i <= nx; i++) {
    front.push([at(i, nz)[0], D / 2]);
    back.push([at(i, 0)[0], -D / 2]);
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let k = 0; k <= nz; k++) {
    left.push([-W / 2, at(0, k)[1]]);
    right.push([W / 2, at(0, k)[1]]);
  }
  skirt(front, false);
  skirt(back, true);
  skirt(left, false);
  skirt(right, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, createSubstrateMaterial());
  m.receiveShadow = true;
  m.castShadow = true;
  m.name = 'substrate';
  // Almost fully hidden by the pellets: draw it after them so that the depth test skips it.
  m.renderOrder = 1;
  return m;
}

function createRockGeometry(seed: number, size: [number, number, number], detail: number): THREE.BufferGeometry {
  const noise = new SimplexNoise(seed);
  // Icosahedron is non-indexed; weld vertices so displacement stays watertight and normals smooth.
  const ico = new THREE.IcosahedronGeometry(1, detail);
  ico.deleteAttribute('normal');
  ico.deleteAttribute('uv');
  const g = mergeVertices(ico);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    // Large facets (ridged) + medium noise; flattened bottom so the stone sits on the soil.
    // Seiryu stone: broad planar faces and sharp ridges, only fine surface roughness on top.
    const ridged = 1 - Math.abs(noise.noise3(v.x * 1.1, v.y * 1.1, v.z * 1.1));
    const facets = Math.round(noise.noise3(v.x * 0.8 + 5, v.y * 0.8, v.z * 0.8) * 3) / 3;
    const r = 0.84 + ridged * 0.2 + facets * 0.06 + noise.fbm3(v.x * 6, v.y * 6, v.z * 6, 3) * 0.025;
    v.multiplyScalar(r);
    if (v.y < -0.35) v.y = -0.35 + (v.y + 0.35) * 0.15;
    p.setXYZ(i, v.x * size[0], v.y * size[1], v.z * size[2]);
  }
  g.computeVertexNormals();
  return g;
}

export interface Branch {
  curve: THREE.CatmullRomCurve3;
  r0: number;
  r1: number;
}

/** Radius along a branch: thick for longer near the base, drawn to a point at the tip. */
export const branchRadius = (b: Branch, u: number) => (b.r0 + (b.r1 - b.r0) * u ** 0.8) * Math.min(1, Math.sqrt((1 - u) * 22) + 0.05);

/** Branch with grooves twisting along it, knots and an uneven outline. */
function branchGeometry(b: Branch, seed: number): THREE.BufferGeometry {
  const length = b.curve.getLength();
  const tubular = Math.max(14, Math.round(length * 420));
  const radial = b.r0 > 0.006 ? 26 : b.r0 > 0.0025 ? 14 : 7;
  const g = new THREE.TubeGeometry(b.curve, tubular, 1, radial, false);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const c = new THREE.Vector3();
  const noise = new SimplexNoise(seed);
  for (let i = 0; i <= tubular; i++) {
    const u = i / tubular;
    const s = u * length;
    b.curve.getPointAt(u, c);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      // Walking around a circle in noise space closes the seam.
      const a = ((j % radial) / radial) * Math.PI * 2 + s * 9;
      const [x, y] = [Math.cos(a), Math.sin(a)];
      const groove = -Math.pow(1 - Math.abs(noise.noise3(x * 1.9, y * 1.9, s * 9)), 5) * 0.26;
      const shape = 1.06 + noise.noise3(x * 0.8, y * 0.8, s * 26) * 0.24 + noise.noise3(x * 2.4, y * 2.4, s * 90) * 0.08 + groove;
      v.fromBufferAttribute(p, k).sub(c).multiplyScalar(branchRadius(b, u) * shape).add(c);
      p.setXYZ(k, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i <= tubular; i++) {
    const [a, z] = [i * (radial + 1), i * (radial + 1) + radial];
    v.fromBufferAttribute(n, a).add(c.fromBufferAttribute(n, z)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(z, v.x, v.y, v.z);
  }
  return g;
}

/** Two pieces of branchy wood: a large one arching over the path from the left and a low one on the right. */
function driftwood(terrain: Terrain): Branch[] {
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  /** Point relative to the soil. */
  const S = (x: number, dy: number, z: number) => V(x, terrain.height(x, z) + dy, z);
  const branch = (points: THREE.Vector3[], r0: number, r1: number): Branch => ({ curve: new THREE.CatmullRomCurve3(points), r0, r1 });
  const trunk = branch([S(-0.245, -0.006, 0.045), S(-0.2, 0.035, 0.018), V(-0.145, 0.13, -0.012), V(-0.082, 0.182, -0.04), V(-0.02, 0.212, -0.058), V(0.045, 0.216, -0.066)], 0.019, 0.0028);
  const from = (b: Branch, u: number) => b.curve.getPointAt(u);
  const upper = branch([from(trunk, 0.36), V(-0.178, 0.185, -0.045), V(-0.192, 0.235, -0.062), V(-0.232, 0.285, -0.068)], 0.0085, 0.0018);
  const crown = branch([from(trunk, 0.6), V(-0.088, 0.232, -0.07), V(-0.052, 0.268, -0.082), V(-0.045, 0.302, -0.1)], 0.0065, 0.0014);
  const arm = branch([from(trunk, 0.3), V(-0.125, 0.118, 0.03), S(-0.088, 0.032, 0.056), S(-0.074, -0.004, 0.07)], 0.0085, 0.0045);
  const root = branch([from(trunk, 0.13), S(-0.232, 0.016, -0.012), S(-0.262, 0.008, -0.045), S(-0.283, -0.005, -0.07)], 0.011, 0.004);
  const low = branch([S(0.287, -0.005, 0.058), S(0.258, 0.022, 0.034), V(0.226, 0.108, 0.002), V(0.182, 0.142, -0.028), V(0.15, 0.178, -0.05)], 0.011, 0.002);
  const fork = branch([from(low, 0.42), V(0.243, 0.142, -0.022), V(0.262, 0.182, -0.045)], 0.0052, 0.0014);
  const main = [trunk, upper, crown, arm, root, low, fork];

  // Fine twigs leaving the thinner halves at an angle.
  const rand = mulberry32(419);
  const twigs: Branch[] = [];
  for (const parent of [trunk, trunk, upper, upper, crown, crown, low, fork, trunk, upper]) {
    const u = 0.45 + rand() * 0.45;
    const start = from(parent, u);
    const along = parent.curve.getTangentAt(u);
    const side = V(rand() - 0.5, rand() * 0.7 - 0.1, rand() - 0.5).normalize();
    const dir = along.multiplyScalar(0.7).add(side).normalize();
    const length = 0.028 + rand() * 0.034;
    const bend = V((rand() - 0.5) * 0.4, 0.3, (rand() - 0.5) * 0.4);
    const end = start.clone().addScaledVector(dir, length).addScaledVector(bend, length * 0.6);
    if (end.y > TANK.waterLevel - 0.012) continue;
    twigs.push(branch([start, start.clone().addScaledVector(dir, length * 0.5), end], Math.min(0.003, branchRadius(parent, u) * 0.7), 0.0006));
  }
  return [...main, ...twigs];
}

/** Soil, gravel, stones and wood. Also returns the branches, for the plants growing on them. */
export function createHardscape(terrain: Terrain, granule: number): { group: THREE.Group; wood: Branch[] } {
  const group = new THREE.Group();
  group.name = 'hardscape';
  group.add(createSubstrate(terrain));

  // Iwagumi: main stone right of center, supporting stones stepping down.
  const stones: { x: number; z: number; size: [number, number, number]; rotY: number; tilt: number }[] = [
    { x: 0.075, z: -0.035, size: [0.045, 0.085, 0.038], rotY: 0.4, tilt: -0.12 },
    { x: 0.14, z: 0.01, size: [0.03, 0.045, 0.028], rotY: 1.3, tilt: -0.2 },
    { x: 0.02, z: 0.02, size: [0.026, 0.03, 0.022], rotY: -0.6, tilt: 0.15 },
    { x: 0.2, z: -0.07, size: [0.028, 0.055, 0.03], rotY: 2.1, tilt: -0.1 },
    // Smaller ones edge the gravel path.
    { x: -0.098, z: 0.098, size: [0.015, 0.013, 0.013], rotY: 0.2, tilt: 0 },
    { x: 0.066, z: 0.083, size: [0.017, 0.015, 0.013], rotY: 1.9, tilt: 0.1 },
    { x: 0.088, z: 0.106, size: [0.009, 0.008, 0.008], rotY: 0.9, tilt: 0 },
    { x: -0.062, z: -0.012, size: [0.016, 0.019, 0.014], rotY: 2.6, tilt: -0.1 },
  ];
  stones.forEach((s, i) => {
    const rock = new THREE.Mesh(createRockGeometry(11 + i * 17, s.size, Math.round(Math.min(28, 8 + s.size[0] * 500))), createRockMaterial(i));
    const ground = terrain.height(s.x, s.z);
    rock.position.set(s.x, ground + s.size[1] * 0.25, s.z);
    rock.rotation.set(0, s.rotY, s.tilt);
    rock.castShadow = true;
    rock.receiveShadow = true;
    group.add(rock);
    // Stones are climbable; a column of spheres keeps swimmers off their flanks.
    terrain.addStone(rock);
    for (let y = 0; y < s.size[1]; y += 0.012) {
      terrain.solids.push({ x: s.x, y: ground + y, z: s.z, radius: Math.min(s.size[0], s.size[2]) * Math.sqrt(1 - (y / s.size[1]) ** 2) * 0.85 });
    }
  });

  terrain.findPerches();

  const material = createWoodMaterial();
  const wood = driftwood(terrain);
  wood.forEach((b, k) => {
    const m = new THREE.Mesh(branchGeometry(b, 101 + k), material);
    m.castShadow = true;
    m.receiveShadow = true;
    m.name = 'driftwood';
    group.add(m);
    const n = Math.ceil(b.curve.getLength() / 0.009);
    for (let i = 0; i <= n; i++) {
      const c = b.curve.getPointAt(i / n);
      const radius = branchRadius(b, i / n) * 1.1;
      terrain.solids.push({ x: c.x, y: c.y, z: c.z, radius });
      // Where the wood lies on or just above the soil it cannot be walked through.
      if (c.y - radius - terrain.height(c.x, c.z) < 0.014) terrain.addObstacle({ x: c.x, z: c.z, radius: radius + 0.003, top: c.y + radius });
    }
  });
  // Granules go in last so that none are wasted under the stones.
  group.add(createGranules(terrain, granule));

  return { group, wood };
}
