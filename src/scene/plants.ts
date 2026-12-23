import * as THREE from 'three/webgpu';
import { float, hash, instanceIndex, mix, positionLocal, positionWorld, mx_noise_float, sin, smoothstep, time, uv, vec3 } from 'three/tsl';
import { TANK } from '../config';
import type { Terrain } from '../sim/terrain';
import { mulberry32 } from '../util/noise';

/** Leaf blade along +Y (0..1), width ±0.5, with a V-shaped midrib and an arching tip along +Z. */
function bladeGeometry(rows: number, arch: number, width: (u: number) => number): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const u = r / rows;
    for (let k = -1; k <= 1; k++) {
      pos.push(k * 0.5 * width(u), u - arch * 0.45 * u * u * u, arch * u * u + (k === 0 ? -0.004 : 0));
      uvs.push(k * 0.5 + 0.5, u);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < 2; k++) {
      const a = r * 3 + k;
      idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Thin leaves glow when lit from behind; `sway` is the tip displacement in meters. */
function leafMaterial(dark: THREE.Node<'vec3'>, light: THREE.Node<'vec3'>, sway: number) {
  const m = new THREE.MeshSSSNodeMaterial({ roughness: 0.42, metalness: 0, side: THREE.DoubleSide });
  m.specularIntensity = 0.5;
  const id = hash(instanceIndex);
  const u = uv().y;
  const vein = smoothstep(0.1, 0.0, uv().x.sub(0.5).abs()).mul(0.25);
  const mottling = mx_noise_float(positionWorld.mul(160)).mul(0.12);
  const tone = mix(dark, light, id.mul(0.55).add(u.mul(0.35)).add(vein).add(mottling).clamp(0, 1));
  // Old leaves yellow from the tip.
  const color = mix(tone, vec3(0.2, 0.15, 0.03), smoothstep(0.82, 1, hash(instanceIndex.add(311))).mul(smoothstep(0.35, 1, u)).mul(0.7));
  m.colorNode = color;
  m.thicknessColorNode = color.mul(vec3(1.5, 1.7, 0.7));
  m.thicknessAttenuationNode = float(0.9);
  m.thicknessAmbientNode = float(0.06);
  m.thicknessPowerNode = float(1.8);
  m.thicknessScaleNode = float(1.2);
  const phase = positionWorld.x.mul(14).add(positionWorld.z.mul(9)).add(id.mul(1.6));
  const wave = sin(time.mul(0.75).add(phase)).add(sin(time.mul(1.27).add(phase.mul(1.9))).mul(0.4));
  const bend = u.mul(u).mul(sway);
  m.positionNode = positionLocal.add(vec3(wave.mul(bend), 0, wave.mul(bend).mul(0.45)));
  return m;
}

/** Background Vallisneria, a hairgrass foreground and willow moss on the driftwood and stones. */
export function createPlants(terrain: Terrain, density: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'plants';
  const rand = mulberry32(77);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, ms: THREE.Matrix4[], shadow: boolean, name: string) => {
    const m = new THREE.InstancedMesh(geo, mat, ms.length);
    ms.forEach((mm, i) => m.setMatrixAt(i, mm));
    m.castShadow = shadow;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.name = name;
    group.add(m);
  };
  const place = (x: number, y: number, z: number, yaw: number, lean: number, w: number, h: number) =>
    new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.setFromEuler(e.set(lean, yaw, 0)), new THREE.Vector3(w, h, h));

  // Vallisneria: rosettes of long ribbons in the back corners.
  const ribbons: THREE.Matrix4[] = [];
  const rosettes = Math.round(38 * density);
  for (let i = 0; i < rosettes; i++) {
    const right = i % 5 < 3;
    const x = right ? 0.125 + rand() * 0.155 : -0.285 + rand() * 0.14;
    const z = -0.138 + rand() * (right ? 0.045 : 0.03);
    if (terrain.surface(x, z) > terrain.height(x, z) + 0.002) continue;
    const leaves = 5 + Math.floor(rand() * 4);
    for (let k = 0; k < leaves; k++) {
      const h = 0.12 + rand() * 0.15;
      ribbons.push(place(x, terrain.height(x, z) - 0.003, z, rand() * 6.3, 0.03 + rand() * 0.12, 0.0038 + rand() * 0.003, h));
    }
  }
  const taper = (u: number) => Math.min(1, 0.55 + u * 2) * Math.pow(Math.max(0, 1 - Math.pow(u, 6)), 0.5) + 0.02;
  instanced(bladeGeometry(18, 0.16, taper), leafMaterial(vec3(0.025, 0.07, 0.012), vec3(0.1, 0.19, 0.03), 0.012), ribbons, true, 'vallisneria');

  // Hairgrass: loose tufts in the mid-ground, leaving open soil where the shrimp graze.
  const grass: THREE.Matrix4[] = [];
  const tufts: [number, number, number][] = [[0.23, 0.06, 0.05], [0.09, 0.045, 0.026], [-0.09, -0.08, 0.055], [-0.02, -0.11, 0.05], [-0.25, 0.09, 0.03], [0.17, 0.085, 0.022]];
  for (const [cx, cz, r] of tufts) {
    const n = Math.round(density * r * r * 300000);
    for (let i = 0; i < n; i++) {
      const a = rand() * 6.3;
      const d = Math.pow(rand(), 0.7) * r;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (Math.abs(x) > TANK.width / 2 - 0.006 || Math.abs(z) > TANK.depth / 2 - 0.006 || terrain.surface(x, z) > terrain.height(x, z) + 0.002) continue;
      grass.push(place(x, terrain.height(x, z) - 0.002, z, rand() * 6.3, rand() * 0.4, 0.0009 + rand() * 0.0005, (0.012 + rand() * 0.02) * (1.15 - (0.5 * d) / r)));
    }
  }
  instanced(bladeGeometry(6, 0.35, (u) => 1 - u * 0.75), leafMaterial(vec3(0.02, 0.055, 0.01), vec3(0.085, 0.16, 0.026), 0.0022), grass, false, 'hairgrass');

  // Willow moss: short overlapping fronds growing outwards and drooping off the wood.
  const moss: THREE.Matrix4[] = [];
  const woodAnchors = terrain.solids.filter((s) => s.x < -0.03 && s.radius < 0.012 && s.y > terrain.height(s.x, s.z) + 0.004);
  for (const s of woodAnchors) {
    // Patchy cover, absent from some stretches so that the bark stays visible.
    const cover = 0.5 + 0.5 * Math.sin(s.y * 90 + s.x * 60);
    const n = Math.round(density * 170 * Math.max(0, cover - 0.25));
    for (let i = 0; i < n; i++) {
      const a = rand() * 6.3;
      const lift = 0.35 + rand() * 0.6;
      const r = s.radius * 0.85;
      const h = 0.004 + rand() * 0.006;
      moss.push(place(s.x + Math.sin(a) * r + (rand() - 0.5) * 0.009, s.y + lift * r * 0.8, s.z + Math.cos(a) * r, a + (rand() - 0.5), 0.5 + rand() * 1.3, 0.0011 + rand() * 0.0008, h));
    }
  }
  instanced(mossGeometry(), leafMaterial(vec3(0.014, 0.05, 0.008), vec3(0.07, 0.16, 0.022), 0.0016), moss, true, 'willow-moss');
  return group;
}

/** Feathery frond: a stem with paired leaflets. */
function mossGeometry() {
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const tri = (a: number[], b: number[], c: number[], ua: number, uc: number) => {
    const i = pos.length / 3;
    pos.push(...a, ...b, ...c);
    uvs.push(0.5, ua, 0.5, ua, 0.8, uc);
    idx.push(i, i + 1, i + 2);
  };
  const pairs = 8;
  for (let i = 0; i < pairs; i++) {
    const u = i / pairs;
    const z = 0.3 * u * u;
    const reach = 1.15 * Math.sin(0.5 + u * 2.3);
    for (const side of [-1, 1]) tri([0, u, z], [0, u + 0.13, z + 0.03], [side * reach, u + 0.16, z + 0.07], u, u + 0.1);
  }
  tri([-0.08, 0, 0], [0.08, 0, 0], [0, 1.08, 0.33], 0, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
