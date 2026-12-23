import type { PerspectiveCamera, Vector3 } from 'three/webgpu';

type Pixels = (size: number, distance: number) => number;
type Listener = (camera: Vector3, pixels: Pixels) => void;

const listeners = new Set<Listener>();

/** Register a level-of-detail switch. Returns a function that removes it. */
export function onDetail(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Pick detail levels by the size on screen; `height` is the vertical resolution in physical pixels. */
export function updateDetail(camera: PerspectiveCamera, height: number) {
  const scale = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  for (const listener of listeners) listener(camera.position, (size, distance) => (size / distance) * scale);
}
