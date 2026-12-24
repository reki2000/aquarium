import * as THREE from 'three/webgpu';
import { float, normalWorld, positionView, positionWorld, smoothstep, vec4 } from 'three/tsl';
import { TANK } from '../config';
import { createGlassEdgeMaterial, view } from '../materials/water';

/**
 * Glass edges and silicone beads of the tank. Parts that are seen directly, not through the water, are drawn in a
 * scene of their own and laid over the picture after refraction: bent rays would otherwise pick them up and repeat
 * the nearest corner as crooked copies on both sides.
 */
export class TankFrame {
  /** Parts seen through the water, for the main scene. */
  readonly group = new THREE.Group();
  /** Parts seen directly. Their colors are data for the refraction pass; see `overlayMaterial`. */
  readonly overlay = new THREE.Scene();
  private parts: { inner: THREE.Object3D; outer: THREE.Object3D; direct: (camera: THREE.Vector3) => boolean }[] = [];

  constructor() {
    const { width: W, depth: D, height: H, glass: G } = TANK;
    this.group.name = 'frame';
    const glass = createGlassEdgeMaterial();
    const silicone = new THREE.MeshPhysicalNodeMaterial({ color: 0x050607, roughness: 0.35, clearcoat: 0.6 });
    const [glassData, siliconeData] = [overlayMaterial(0.8, 1), overlayMaterial(1, -1)];
    const add = (direct: (camera: THREE.Vector3) => boolean, ...boxes: { size: [number, number, number]; at: [number, number, number]; bead?: boolean }[]) => {
      const build = (a: THREE.Material, b: THREE.Material) => {
        const g = new THREE.Group();
        for (const { size, at, bead } of boxes) {
          const m = new THREE.Mesh(new THREE.BoxGeometry(...size), bead ? b : a);
          m.position.set(...at);
          if (bead) m.rotation.y = Math.PI / 4;
          else m.renderOrder = 2;
          g.add(m);
        }
        return g;
      };
      const part = { inner: build(glass, silicone), outer: build(glassData, siliconeData), direct };
      part.outer.visible = false;
      this.group.add(part.inner);
      this.overlay.add(part.outer);
      this.parts.push(part);
    };
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        add((c) => c.x * sx > W / 2 || c.z * sz > D / 2,
          { size: [G, H, G], at: [sx * (W + G) / 2, H / 2, sz * (D + G) / 2] },
          { size: [0.004, H - 0.004, 0.004], at: [sx * (W / 2 - 0.0015), H / 2, sz * (D / 2 - 0.0015)], bead: true });
      }
    }
    const rim = 0.0012;
    for (const s of [-1, 1]) {
      add((c) => c.z * s > D / 2 || c.y > H, { size: [W, rim, G], at: [0, H - rim / 2, s * (D + G) / 2] });
      add((c) => c.x * s > W / 2 || c.y > H, { size: [G, rim, D], at: [s * (W + G) / 2, H - rim / 2, 0] });
    }
  }

  /** Decide which parts are laid over the picture: from below none, as the cabinet can hide them. Close-ups ignore those in the way. */
  update(camera: THREE.Vector3) {
    for (const { inner, outer, direct } of this.parts) {
      const near = direct(camera);
      outer.visible = near && camera.y > 0 && view.outside.value > 0;
      inner.visible = !near || (camera.y <= 0 && view.outside.value > 0);
    }
  }
}

/** Writes brightness (negative for silicone) and distance ahead of the camera, both times the opacity, and the opacity. */
function overlayMaterial(opacity: number, sign: number) {
  const m = new THREE.NodeMaterial();
  // A soft reflection of the room runs down the faces.
  const sheen = smoothstep(0, TANK.height, positionWorld.y).mul(0.5).add(normalWorld.z.abs().mul(0.3)).add(0.45);
  m.fragmentNode = vec4(sheen.mul(opacity * sign), positionView.z.negate().mul(opacity), float(opacity), 1);
  return m;
}
