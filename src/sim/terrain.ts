import { Vector3, type BufferAttribute, type Mesh } from 'three/webgpu';
import { TANK } from '../config';
import { SimplexNoise, clamp, smoothstep } from '../util/noise';

export interface Obstacle {
  x: number;
  z: number;
  /** Footprint radius on the substrate. */
  radius: number;
  top: number;
}

/** Sphere approximating wood or stone in the water column, avoided by swimming shrimp. */
export interface Solid {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** Spacing of the baked stone surface (m). */
const CELL = 0.0015;

/**
 * Substrate heightfield + static obstacles. The single source of truth shared by
 * geometry generation (substrate mesh, hardscape placement) and shrimp locomotion.
 */
export class Terrain {
  /** Footprints that cannot be walked over (wood). Stones are part of the walkable surface instead. */
  readonly obstacles: Obstacle[] = [];
  readonly solids: Solid[] = [];
  readonly waterLevel = TANK.waterLevel;
  /** Gently sloping spots on top of the stones where a shrimp can settle. */
  readonly perches: { x: number; y: number; z: number }[] = [];
  private nx = Math.round(TANK.width / CELL) + 1;
  private nz = Math.round(TANK.depth / CELL) + 1;
  private stone = new Float32Array(this.nx * this.nz).fill(-1);
  /** Soil and stones combined, baked once the stones are in place. */
  private ground: Float32Array | null = null;
  private noise = new SimplexNoise(7);

  /** Inner walkable bounds (x/z), inset from the glass. */
  readonly bounds = {
    minX: -TANK.width / 2 + 0.012,
    maxX: TANK.width / 2 - 0.012,
    minZ: -TANK.depth / 2 + 0.012,
    maxZ: TANK.depth / 2 - 0.012,
  };

  /** Substrate surface height (m) at world x/z. Classic front-low / back-high slope with soft mounds. */
  height(x: number, z: number): number {
    const d = (TANK.depth / 2 - z) / TANK.depth; // 0 front .. 1 back
    const slope = 0.03 + 0.05 * smoothstep(0, 1, d);
    const mound = this.noise.fbm2(x * 6, z * 6, 3) * 0.007;
    const ridge = Math.exp(-((x + 0.12) ** 2) / 0.006 - ((z + 0.05) ** 2) / 0.01) * 0.018;
    return slope + mound + ridge;
  }

  normal(x: number, z: number, target = new Vector3()): Vector3 {
    const e = 0.002;
    const hx = this.height(x + e, z) - this.height(x - e, z);
    const hz = this.height(x, z + e) - this.height(x, z - e);
    return target.set(-hx, 2 * e, -hz).normalize();
  }

  /** Height of whatever a shrimp stands on at x/z: soil or the top of a stone. */
  surface(x: number, z: number): number {
    const fx = clamp((x + TANK.width / 2) / CELL, 0, this.nx - 1.001);
    const fz = clamp((z + TANK.depth / 2) / CELL, 0, this.nz - 1.001);
    const i = Math.floor(fx);
    const k = Math.floor(fz);
    const u = fx - i;
    const v = fz - k;
    const g = this.ground;
    if (g) {
      const c = k * this.nx + i;
      return (g[c] * (1 - u) + g[c + 1] * u) * (1 - v) + (g[c + this.nx] * (1 - u) + g[c + this.nx + 1] * u) * v;
    }
    const soil = this.height(x, z);
    const at = (a: number, b: number) => Math.max(soil, this.stone[b * this.nx + a]);
    return (at(i, k) * (1 - u) + at(i + 1, k) * u) * (1 - v) + (at(i, k + 1) * (1 - u) + at(i + 1, k + 1) * u) * v;
  }

  surfaceNormal(x: number, z: number, target = new Vector3()): Vector3 {
    const e = 0.003;
    return target.set(this.surface(x - e, z) - this.surface(x + e, z), 2 * e, this.surface(x, z - e) - this.surface(x, z + e)).normalize();
  }

  /** Call once after every stone has been added. */
  findPerches() {
    this.ground = this.stone.map((stone, c) => Math.max(stone, this.height((c % this.nx) * CELL - TANK.width / 2, Math.floor(c / this.nx) * CELL - TANK.depth / 2)));
    for (let k = 4; k < this.nz - 4; k += 4) {
      for (let i = 4; i < this.nx - 4; i += 4) {
        const x = i * CELL - TANK.width / 2;
        const z = k * CELL - TANK.depth / 2;
        const y = this.surface(x, z);
        if (y > this.height(x, z) + 0.008 && this.surfaceNormal(x, z).y > 0.72) this.perches.push({ x, y, z });
      }
    }
  }

  /** Rasterize the upper side of a mesh into the walkable surface. */
  addStone(mesh: Mesh) {
    mesh.updateMatrixWorld(true);
    const p = mesh.geometry.attributes.position;
    const index = mesh.geometry.index!;
    const v = Array.from({ length: p.count }, (_, i) => new Vector3().fromBufferAttribute(p as BufferAttribute, i).applyMatrix4(mesh.matrixWorld));
    for (let f = 0; f < index.count; f += 3) {
      const [a, b, c] = [v[index.getX(f)], v[index.getX(f + 1)], v[index.getX(f + 2)]];
      const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(det) < 1e-14) continue;
      const cell = (value: number, half: number, max: number) => clamp((value + half) / CELL, 0, max - 1);
      const i0 = Math.ceil(cell(Math.min(a.x, b.x, c.x), TANK.width / 2, this.nx));
      const i1 = Math.floor(cell(Math.max(a.x, b.x, c.x), TANK.width / 2, this.nx));
      const k0 = Math.ceil(cell(Math.min(a.z, b.z, c.z), TANK.depth / 2, this.nz));
      const k1 = Math.floor(cell(Math.max(a.z, b.z, c.z), TANK.depth / 2, this.nz));
      for (let k = k0; k <= k1; k++) {
        for (let i = i0; i <= i1; i++) {
          const x = i * CELL - TANK.width / 2;
          const z = k * CELL - TANK.depth / 2;
          const wa = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / det;
          const wb = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / det;
          const wc = 1 - wa - wb;
          if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
          const at = k * this.nx + i;
          this.stone[at] = Math.max(this.stone[at], wa * a.y + wb * b.y + wc * c.y);
        }
      }
    }
  }

  addObstacle(o: Obstacle) {
    this.obstacles.push(o);
  }

  /** Signed distance (m) to the nearest obstacle edge or wall margin; negative means inside. */
  clearance(x: number, z: number): number {
    const b = this.bounds;
    let d = Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z);
    for (const o of this.obstacles) {
      d = Math.min(d, Math.hypot(x - o.x, z - o.z) - o.radius);
    }
    return d;
  }
}
