import type { Matrix4 } from 'three/webgpu';
import { SimplexNoise } from '../util/noise';

const noise = new SimplexNoise(53);

/** Middle of the gravel path at depth z: it winds from the front pane to the back between wood and stones. */
export const pathCenter = (z: number) => -0.012 - 0.022 * Math.sin((0.15 - z) * 17) + (0.15 - z) * 0.02;

/** Distance (m) inside the edge of the gravel path; negative on the planted soil. */
export function gravelPath(x: number, z: number) {
  const half = 0.02 + 0.055 * Math.max(0, (z + 0.12) / 0.27) ** 1.3;
  return half - Math.abs(x - pathCenter(z)) + noise.fbm2(x * 45, z * 45, 2) * 0.008;
}

/** Cut instances into compact groups by halving along the longer side, each of `size` except the last. */
export function split<T extends { matrix: Matrix4 }>(all: T[], size: number): T[][] {
  if (all.length <= size) return all.length ? [all] : [];
  const extent = (i: number) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (const { matrix: m } of all) [lo, hi] = [Math.min(lo, m.elements[i]), Math.max(hi, m.elements[i])];
    return hi - lo;
  };
  const axis = extent(12) > extent(14) ? 12 : 14;
  all.sort((a, b) => a.matrix.elements[axis] - b.matrix.elements[axis]);
  const half = Math.ceil(all.length / size / 2) * size;
  return [...split(all.slice(0, half), size), ...split(all.slice(half), size)];
}
