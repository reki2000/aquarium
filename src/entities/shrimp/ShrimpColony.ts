import * as THREE from 'three/webgpu';
import { gravelPath } from '../../scene/layout';
import type { Terrain } from '../../sim/terrain';
import { mulberry32 } from '../../util/noise';
import { JointSet } from './joints';
import { createProceduralShrimp, disposeProceduralShrimp, type ShrimpIndividual, type ShrimpRigTemplate } from './ProceduralShrimp';
import { GLTF_BODY_LENGTH, cloneGltfShrimp, tryLoadGltfShrimp } from './GltfShrimp';
import { ShrimpBrain } from './ShrimpBrain';
import { ShrimpRig } from './ShrimpRig';
import { SPECIES, SPECIES_IDS, type SpeciesId } from './species';

const UP = new THREE.Vector3(0, 1, 0);
const _n = new THREE.Vector3();
const _f = new THREE.Vector3();
const _x = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _tilt = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');

export class Shrimp {
  readonly object: THREE.Object3D;
  private rig: ShrimpRig;
  private placed = false;
  /** Time not yet passed on to the limbs. */
  private pending = 0;

  constructor(
    readonly species: SpeciesId, readonly look: ShrimpIndividual, model: ShrimpRigTemplate, readonly brain: ShrimpBrain,
    modelLength: number, rand: () => number,
  ) {
    this.object = model.root;
    this.object.scale.setScalar(brain.length / modelLength);
    this.object.userData.shrimp = this;
    this.rig = new ShrimpRig(this.object, new JointSet(this.object, model.resolve), rand() * 100, modelLength, SPECIES[species].behavior.pickRate, rand);
  }

  /** `limbs` false moves the body only; the limbs catch up on the next call. */
  update(dt: number, terrain: Terrain, neighbours: readonly ShrimpBrain[], limbs = true) {
    const b = this.brain;
    b.update(dt, neighbours);

    // Fit the body to the ground under its whole footprint; level out while swimming.
    const h = b.length * 0.28;
    const sin = Math.sin(b.heading);
    const cos = Math.cos(b.heading);
    const front = terrain.surface(b.x + sin * h, b.z + cos * h);
    const back = terrain.surface(b.x - sin * h, b.z - cos * h);
    const w = b.length * 0.13;
    const left = terrain.surface(b.x + cos * w, b.z - sin * w);
    const right = terrain.surface(b.x - cos * w, b.z + sin * w);
    const pitch = THREE.MathUtils.clamp((front - back) / (2 * h), -1.2, 1.2);
    const roll = THREE.MathUtils.clamp((left - right) / (2 * w), -0.9, 0.9);
    _n.set(-sin * pitch - cos * roll, 1, -cos * pitch + sin * roll).normalize().lerp(UP, b.swim).normalize();
    _f.set(sin, 0, cos).addScaledVector(_n, -_f.dot(_n)).normalize();
    _x.crossVectors(_n, _f).normalize();
    _q.setFromRotationMatrix(_m.makeBasis(_x, _n, _f)).multiply(_tilt.setFromEuler(_e.set(-b.pitch, 0, b.bank)));
    this.object.quaternion.slerp(_q, this.placed ? Math.min(1, dt * 11) : 1);
    this.object.position.set(b.x, b.y, b.z);
    this.placed = true;
    this.pending += dt;
    if (!limbs) return;
    this.rig.update(this.pending, b, terrain);
    this.pending = 0;
  }
}

export class ShrimpColony {
  readonly group = new THREE.Group();
  readonly shrimp: Shrimp[] = [];
  /** A user-supplied model replaces the cherry shrimp only. */
  private gltf: ShrimpRigTemplate | null = null;
  private rand = mulberry32(42);
  private frame = 0;

  constructor(private terrain: Terrain) {
    this.group.name = 'shrimp-colony';
  }

  get source() {
    return this.gltf ? 'gltf' : 'procedural';
  }

  async spawn(counts: Record<SpeciesId, number>) {
    this.gltf = await tryLoadGltfShrimp().catch((e) => {
      console.warn('[shrimp] failed to load glTF model, using the procedural cherry shrimp', e);
      return null;
    });
    for (const id of SPECIES_IDS) this.setCount(id, counts[id]);
  }

  count(id: SpeciesId) {
    return this.shrimp.filter((s) => s.species === id).length;
  }

  /** Add or remove individuals until `n` of the species are in the tank. */
  setCount(id: SpeciesId, n: number) {
    for (let k = this.count(id); k < n; k++) this.add(id);
    for (let k = this.count(id); k > n; k--) {
      const i = this.shrimp.map((s) => s.species).lastIndexOf(id);
      const [gone] = this.shrimp.splice(i, 1);
      this.group.remove(gone.object);
      if (!(id === 'cherry' && this.gltf)) disposeProceduralShrimp(gone.object);
    }
  }

  private add(id: SpeciesId) {
    const rand = this.rand;
    const def = SPECIES[id];
    // Females are larger and more intensely colored than males.
    const female = rand() < 0.6;
    const look: ShrimpIndividual = {
      seed: rand(),
      grade: female ? 0.62 + rand() * 0.38 : 0.2 + rand() * 0.45,
      female,
      berried: female && rand() < def.berried,
    };
    const length = def.length * (female ? 0.92 + rand() * 0.14 : def.maleScale * (0.93 + rand() * 0.14));
    const external = id === 'cherry' ? this.gltf : null;
    const model = external ? cloneGltfShrimp(external) : createProceduralShrimp(id, look);

    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 60; attempt++) {
      x = (rand() - 0.5) * 0.52;
      z = (rand() - 0.5) * 0.25;
      if (gravelPath(x, z) < 0 && rand() < 0.6) continue;
      const free = this.shrimp.every((s) => Math.hypot(s.brain.x - x, s.brain.z - z) > (s.brain.length + length) * 0.5);
      if (free && this.terrain.clearance(x, z) > 0.012 && this.terrain.surfaceNormal(x, z).y > 0.8) break;
    }
    const s = new Shrimp(id, look, model, new ShrimpBrain(this.terrain, rand, def, length, x, z), external ? GLTF_BODY_LENGTH : def.length, rand);
    this.shrimp.push(s);
    this.group.add(s.object);
  }

  /** Startle every shrimp within `radius` of a point. */
  startle(at: THREE.Vector3Like, radius: number) {
    for (const s of this.shrimp) {
      const b = s.brain;
      if (Math.hypot(b.x - at.x, b.y - at.y, b.z - at.z) < radius) b.startle();
    }
  }

  /** Seen from `viewer`, limbs of distant shrimp are too small to notice that they move on every other frame only. */
  update(dt: number, viewer?: THREE.Vector3) {
    const brains = this.shrimp.map((s) => s.brain);
    this.frame++;
    this.shrimp.forEach((s, i) => {
      const near = !viewer || viewer.distanceTo(s.object.position) < s.brain.length * 14;
      s.update(dt, this.terrain, brains, near || (this.frame + i) % 2 === 0);
    });
  }
}
