import * as THREE from 'three/webgpu';
import { buildAnatomy, type Anatomy, type Role } from './anatomy';
import { getShrimpMaterials } from './shrimpMaterials';
import { SPECIES, type SpeciesId } from './species';

export interface ShrimpRigTemplate {
  root: THREE.Object3D;
  /** Name → node lookup for JointSet. */
  resolve: (name: string) => THREE.Object3D | undefined;
}

/** Per-individual look, read by the shared species materials through object uniforms. */
export interface ShrimpIndividual {
  /** 0..1, shifts patterns and pigment patches. */
  seed: number;
  /** 0 = pale, 1 = fully pigmented. */
  grade: number;
  female: boolean;
  berried: boolean;
}

const anatomies = new Map<SpeciesId, Anatomy>();
function getAnatomy(id: SpeciesId) {
  let a = anatomies.get(id);
  if (!a) anatomies.set(id, (a = buildAnatomy(SPECIES[id])));
  return a;
}

/** Instantiate one shrimp: its own skeleton, with geometry and materials shared by the species. */
export function createProceduralShrimp(id: SpeciesId, look: ShrimpIndividual): ShrimpRigTemplate {
  const { joints, geometry } = getAnatomy(id);
  const mats = getShrimpMaterials(id);
  const root = new THREE.Group();
  root.name = 'shrimp';
  const bones = joints.map((def) => {
    const bone = new THREE.Bone();
    bone.name = def.name;
    bone.position.copy(def.at);
    if (def.parent >= 0) bone.position.sub(joints[def.parent].at);
    return bone;
  });
  joints.forEach((def, i) => (def.parent >= 0 ? bones[def.parent] : root).add(bones[i]));
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  for (const role of Object.keys(geometry) as Role[]) {
    if (role === 'eggs' && !look.berried) continue;
    if (role === 'organ' && !mats.organ) continue;
    const m = new THREE.SkinnedMesh(geometry[role], mats[role]!);
    m.name = `shrimp-${role}`;
    m.userData.look = look;
    m.castShadow = role === 'shell' || role === 'limb' || role === 'eggs';
    m.receiveShadow = role !== 'organ';
    // Bounds are of the rest pose; a curled or swimming shrimp leaves them, so skip culling.
    m.frustumCulled = false;
    root.add(m);
    m.bind(skeleton, new THREE.Matrix4());
  }
  const byName = new Map(bones.map((o) => [o.name, o]));
  return { root, resolve: (name) => byName.get(name) };
}

/** Release the per-individual GPU resources (shared geometry and materials stay cached). */
export function disposeProceduralShrimp(root: THREE.Object3D) {
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
  });
}
