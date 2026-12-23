import * as THREE from 'three/webgpu';
import type { ShrimpColony } from '../entities/shrimp/ShrimpColony';
import { SPECIES, SPECIES_IDS } from '../entities/shrimp/species';
import type { Terrain } from '../sim/terrain';
import { gravelPath, pathCenter } from './layout';
import type { Sights } from './plants';

/** Seconds to fade out before a cut, and to fade in after it. */
const FADE = 0.8;

interface Shot {
  seconds: number;
  /** Place the camera and its target for the progress t (0 to 1) of the shot. */
  frame: (t: number, dt: number, camera: THREE.PerspectiveCamera, target: THREE.Vector3) => void;
}

const mix = THREE.MathUtils.lerp;

/** Slow camera moves over a sequence of scenes, cut together with short fades. */
export class Cinema {
  private index = -1;
  private time = 0;
  private shot: Shot | null = null;
  private species = 0;
  private scenes: (() => Shot)[];

  constructor(private terrain: Terrain, private colony: ShrimpColony, sights: Sights, private curtain: HTMLElement) {
    const shrimp = () => this.shrimp();
    this.scenes = [
      () => this.overview(-0.3, 0.12, 0.17, 0.68, 11),
      shrimp,
      () => this.alongPath(),
      shrimp,
      () => this.around(sights.anubias, 0.105, [-0.75, 0.25], [0.3, 0.14], 11),
      shrimp,
      () => this.around(new THREE.Vector3(0.05, 0.075, -0.01), 0.24, [0.6, -0.05], [0.12, 0.3], 12),
      shrimp,
      () => this.around(sights.moss, 0.075, [-0.3, 0.55], [-0.3, 0.05], 11),
      shrimp,
      () => this.overview(0.42, 0.05, 0.26, 0.6, 11),
    ];
  }

  /** Begin with the first scene. */
  start() {
    this.index = -1;
    this.shot = null;
  }

  /** Lift the curtain when another camera mode takes over. */
  stop() {
    this.curtain.style.opacity = '0';
  }

  update(dt: number, camera: THREE.PerspectiveCamera, target: THREE.Vector3) {
    this.time += dt;
    if (!this.shot || this.time >= this.shot.seconds) {
      this.index = (this.index + 1) % this.scenes.length;
      this.shot = this.scenes[this.index]();
      this.time = 0;
    }
    const { seconds, frame } = this.shot;
    frame(this.time / seconds, dt, camera, target);
    camera.lookAt(target);
    const shut = Math.max(1 - this.time / FADE, 1 - (seconds - this.time) / FADE, 0);
    this.curtain.style.opacity = String(shut * shut * (3 - 2 * shut));
  }

  /** Most of the tank from outside, in an arc between two angles. */
  private overview(from: number, to: number, height: number, distance: number, seconds: number): Shot {
    return {
      seconds,
      frame: (t, _, camera, target) => {
        const a = mix(from, to, t);
        // Step back on narrow screens so that enough of the tank fits.
        const d = distance * mix(1, 0.88, t) * Math.max(1, 1.3 / camera.aspect);
        target.set(0, 0.125, 0);
        camera.position.set(Math.sin(a) * d, height, Math.cos(a) * d);
      },
    };
  }

  /** Arc around a fixed point: azimuth (0 = from the front) and elevation run between two values. */
  private around(point: THREE.Vector3, distance: number, azimuth: [number, number], elevation: [number, number], seconds: number): Shot {
    return {
      seconds,
      frame: (t, _, camera, target) => {
        const [a, e] = [mix(...azimuth, t), mix(...elevation, t)];
        const d = distance * mix(1, 0.86, t);
        target.copy(point);
        camera.position.set(point.x + Math.sin(a) * Math.cos(e) * d, point.y + Math.sin(e) * d, point.z + Math.cos(a) * Math.cos(e) * d);
        this.lift(camera, 0.02);
      },
    };
  }

  /** Glide over the gravel between the plants, at a shrimp's height. */
  private alongPath(): Shot {
    return {
      seconds: 14,
      frame: (t, _, camera, target) => {
        const z = mix(0.165, 0.05, t);
        const ahead = z - 0.17;
        camera.position.set(pathCenter(z) + mix(0.02, 0, t), this.terrain.height(0, Math.min(z, 0.14)) + mix(0.036, 0.026, t), z);
        target.set(pathCenter(ahead) + 0.008, this.terrain.height(0, ahead) + mix(0.02, 0.04, t), ahead);
      },
    };
  }

  /** Close-up of a shrimp in the open, the species taking turns. */
  private shrimp(): Shot {
    const all = this.colony.shrimp;
    if (!all.length) return this.overview(-0.1, 0.4, 0.12, 0.6, 10);
    let pool: typeof all = [];
    while (!pool.length) {
      const id = SPECIES_IDS[this.species++ % SPECIES_IDS.length];
      pool = all.filter((s) => s.species === id);
    }
    const appeal = (s: (typeof all)[number]) => {
      const { x, z, y } = s.object.position;
      return (gravelPath(x, z) > 0 ? 3 : 0) + z * 6 + Math.min(0.03, this.terrain.clearance(x, z)) * 25 - (y > this.terrain.surface(x, z) + 0.02 ? 1.5 : 0) + Math.random() * 0.6;
    };
    const star = pool.map((s) => ({ s, score: appeal(s) })).reduce((a, b) => (b.score > a.score ? b : a)).s;
    const size = SPECIES[star.species].length;
    // Side view from whichever flank faces the front pane, never from behind the plants.
    const flank = Math.cos(star.brain.heading + Math.PI / 2) > 0 ? Math.PI / 2 : -Math.PI / 2;
    const middle = THREE.MathUtils.clamp(Math.atan2(Math.sin(star.brain.heading + flank), Math.cos(star.brain.heading + flank)), -0.85, 0.85);
    const turn = Math.random() < 0.5 ? 1 : -1;
    const at = star.object.position.clone();
    return {
      seconds: 11,
      frame: (t, dt, camera, target) => {
        at.lerp(star.object.position, 1 - Math.exp(-dt * 2.5));
        const a = middle + turn * mix(-0.4, 0.4, t);
        const e = mix(0.42, 0.26, t);
        const d = size * mix(2.7, 2.05, t) * Math.max(1, 1.2 / camera.aspect);
        target.set(at.x, at.y + size * 0.15, at.z);
        camera.position.set(at.x + Math.sin(a) * Math.cos(e) * d, at.y + Math.sin(e) * d, at.z + Math.cos(a) * Math.cos(e) * d);
        this.lift(camera, 0.012);
      },
    };
  }

  /** Keep the camera above soil, stones and lawn. */
  private lift(camera: THREE.PerspectiveCamera, gap: number) {
    const { x, z } = camera.position;
    camera.position.y = Math.max(camera.position.y, this.terrain.surface(x, z) + gap);
  }
}
