import * as THREE from 'three/webgpu';
import { buildAnatomy, type Anatomy, type Role } from './anatomy';
import { getShrimpMaterials } from './shrimpMaterials';
import { SPECIES, type SpeciesId } from './species';
import { onDetail } from '../../scene/detail';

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

/** Length on screen (px) above which the detailed meshes are used, and the margin against flickering between the two. */
const DETAIL_PIXELS = 170;
const DETAIL_MARGIN = 1.15;
/** Layer seen by the lamp only (see setupLighting). */
export const SHADOW_LAYER = 1;

/** Detailed and coarse anatomy; both have the same skeleton. */
const anatomies = new Map<SpeciesId, [Anatomy, Anatomy]>();
function getAnatomy(id: SpeciesId) {
  let a = anatomies.get(id);
  if (!a) anatomies.set(id, (a = [buildAnatomy(SPECIES[id]), buildAnatomy(SPECIES[id], true)]));
  return a;
}

/** Instantiate one shrimp: its own skeleton, with geometry and materials shared by the species. */
export function createProceduralShrimp(id: SpeciesId, look: ShrimpIndividual): ShrimpRigTemplate {
  const levels = getAnatomy(id);
  const { joints } = levels[0];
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

  // Bounds of the rest pose would miss a curled or swimming shrimp; this sphere holds every pose and the antennae.
  const reach = new THREE.Sphere(new THREE.Vector3(0, 0, SPECIES[id].length * 0.2), SPECIES[id].length * 1.7);
  const meshes = levels.map(({ geometry }, level) => (Object.keys(geometry) as Role[]).flatMap((role) => {
    if ((role === 'eggs' && !look.berried) || (role === 'organ' && !mats.organ)) return [];
    const m = new THREE.SkinnedMesh(geometry[role], mats[role]!);
    m.name = `shrimp-${role}`;
    m.userData.look = look;
    m.receiveShadow = role !== 'organ';
    // Shadows always come from the coarse meshes, which the camera sees only from afar.
    m.castShadow = level === 1 && (role === 'shell' || role === 'limb' || role === 'eggs');
    if (m.castShadow) m.layers.enable(SHADOW_LAYER);
    root.add(m);
    m.bind(skeleton, new THREE.Matrix4());
    m.boundingSphere = reach;
    return [m];
  }));
  let near = false;
  const at = new THREE.Vector3();
  const stop = onDetail((camera, pixels) => {
    const size = pixels(SPECIES[id].length * root.scale.x, Math.max(0.01, camera.distanceTo(root.getWorldPosition(at))));
    near = size > DETAIL_PIXELS * (near ? 1 / DETAIL_MARGIN : DETAIL_MARGIN);
    for (const m of meshes[0]) m.visible = near;
    for (const m of meshes[1]) {
      if (near) m.layers.disable(0);
      else m.layers.enable(0);
      m.visible = !near || m.castShadow;
    }
  });
  root.addEventListener('removed', stop);
  const byName = new Map(bones.map((o) => [o.name, o]));
  return { root, resolve: (name) => byName.get(name) };
}

/** Release the per-individual GPU resources (shared geometry and materials stay cached). */
export function disposeProceduralShrimp(root: THREE.Object3D) {
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
  });
}
