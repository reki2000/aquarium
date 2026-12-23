import * as THREE from 'three/webgpu';
import {
  ABDOMEN_SEGMENTS, ANTENNA_SEGMENTS, ANTENNULE_SEGMENTS, LEG_PAIRS, PLEOPOD_PAIRS, SIDES, jointName, type Side,
} from './joints';
import type { SpeciesDef } from './species';
import { mulberry32 } from '../../util/noise';

/**
 * Procedural caridean anatomy, built once per species in its rest pose and skinned to one skeleton.
 * Shrimp space: +Z head, +Y up, +X the animal's left. `s` runs rostrum tip (0) → telson tip (1).
 */
export type Role = 'organ' | 'shell' | 'limb' | 'fan' | 'eye' | 'eggs';
export interface JointDef { name: string; parent: number; at: THREE.Vector3 }
export interface Anatomy { joints: JointDef[]; geometry: Record<Role, THREE.BufferGeometry> }

/** Boundaries of abdominal segments 1–6 in s. The sixth segment is the longest. */
export const ABDOMEN = [0.385, 0.455, 0.555, 0.645, 0.71, 0.77, 0.875];
const CARAPACE_END = 0.4;
const PIVOT = 0.3;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const smooth = THREE.MathUtils.smoothstep;

type Skin = (u: number) => [number, number, number]; // bone a, bone b, weight of b

class Builder {
  pos: number[] = [];
  uv: number[] = [];
  si: number[] = [];
  sw: number[] = [];
  idx: number[] = [];

  /** `coarse` builds the light version used for distant shrimp and for shadows. */
  constructor(readonly coarse = false) {}

  /** Number of subdivisions, reduced in the light version but never below `least`. */
  steps(n: number, least: number, share = 0.4) {
    return this.coarse ? Math.min(n, Math.max(least, Math.round(n * share))) : n;
  }

  vertex(p: THREE.Vector3, u: number, v: number, skin: [number, number, number]) {
    this.pos.push(p.x, p.y, p.z);
    this.uv.push(u, v);
    this.si.push(skin[0], skin[1], 0, 0);
    this.sw.push(1 - skin[2], skin[2], 0, 0);
    return this.pos.length / 3 - 1;
  }

  /** Stitch (rows + 1) rings of `n` vertices starting at `base`. */
  stitch(base: number, rows: number, n: number, closed: boolean) {
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < (closed ? n : n - 1); k++) {
        const a = base + r * n + k;
        const b = base + r * n + ((k + 1) % n);
        this.idx.push(a, b, a + n, b, b + n, a + n);
      }
    }
  }

  /** Round tube along a path. uv = (0..1 along, `tag`). */
  tube(path: (u: number) => THREE.Vector3, radius: (u: number) => number, rows: number, n: number, skin: Skin, tag = 0) {
    rows = this.steps(rows, 2);
    n = this.steps(n, 4, 0.5);
    const base = this.pos.length / 3;
    const t = V(0, 0, 0);
    const side = V(0, 0, 0);
    const up = V(0, 0, 0);
    const prev = V(0, 0, 0);
    for (let r = 0; r <= rows; r++) {
      const u = r / rows;
      const c = path(u);
      t.copy(path(Math.min(1, u + 0.01))).sub(path(Math.max(0, u - 0.01))).normalize();
      if (r === 0) side.crossVectors(Math.abs(t.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0), t).normalize();
      else side.copy(prev).addScaledVector(t, -prev.dot(t)).normalize();
      prev.copy(side);
      up.crossVectors(t, side);
      const rad = radius(u);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        this.vertex(c.clone().addScaledVector(side, Math.cos(a) * rad).addScaledVector(up, Math.sin(a) * rad), u, tag, skin(u));
      }
    }
    this.stitch(base, rows, n, true);
    // Close both ends so that no joint shows a hollow tube.
    const first = this.vertex(path(0), 0, tag, skin(0));
    const last = this.vertex(path(1), 1, tag, skin(1));
    for (let k = 0; k < n; k++) {
      const next = (k + 1) % n;
      this.idx.push(first, base + next, base + k, last, base + rows * n + k, base + rows * n + next);
    }
  }

  /** Thin leaf (antennal scale, uropod, pleopod): `along` × `across` frame with a rounded outline. */
  leaf(origin: THREE.Vector3, along: THREE.Vector3, across: THREE.Vector3, len: number, width: number, bone: number, bend = 0, hinge = bone) {
    const base = this.pos.length / 3;
    const normal = V(0, 0, 0).crossVectors(along, across).normalize();
    const rows = this.steps(12, 5);
    const cols = this.steps(7, 3);
    for (let r = 0; r <= rows; r++) {
      const u = r / rows;
      const w = width * Math.pow(Math.sin(Math.PI * Math.min(0.985, 0.08 + 0.92 * Math.pow(u, 0.8))), 0.62);
      for (let k = 0; k < cols; k++) {
        const v = (k / (cols - 1)) * 2 - 1;
        const p = origin.clone().addScaledVector(along, u * len).addScaledVector(across, v * w * 0.5)
          .addScaledVector(normal, bend * len * u * u - width * 0.1 * v * v);
        // `hinge` carries the root, so that the leaf curves instead of turning as a stiff plate.
        this.vertex(p, u, v * 0.5 + 0.5, [hinge, bone, smooth(u, 0, 0.75)]);
      }
    }
    this.stitch(base, rows, cols, false);
  }

  ellipsoid(c: THREE.Vector3, r: THREE.Vector3, bone: number, tag = 0, rows = 10, n = 16) {
    rows = this.steps(rows, 4);
    n = this.steps(n, 6);
    const base = this.pos.length / 3;
    for (let i = 0; i <= rows; i++) {
      const th = (i / rows) * Math.PI;
      for (let k = 0; k < n; k++) {
        const ph = -(k / n) * Math.PI * 2;
        this.vertex(V(c.x + r.x * Math.sin(th) * Math.cos(ph), c.y + r.y * Math.cos(th), c.z + r.z * Math.sin(th) * Math.sin(ph)),
          i / rows, tag, [bone, bone, 0]);
      }
    }
    // Same winding as the tubes: rings advance downwards, vertices clockwise seen from above.
    for (let i = 0; i < rows; i++) {
      for (let k = 0; k < n; k++) {
        const a = base + i * n + k;
        const b = base + i * n + ((k + 1) % n);
        this.idx.push(a, a + n, b, b, a + n, b + n);
      }
    }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

function sampleProfile(def: SpeciesDef, s: number) {
  const p = def.profile;
  let i = 0;
  while (i < p.length - 2 && s > p[i + 1][0]) i++;
  const k = THREE.MathUtils.clamp((s - p[i][0]) / (p[i + 1][0] - p[i][0]), 0, 1);
  const at = (c: 1 | 2 | 3) => {
    const p0 = p[Math.max(0, i - 1)];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[Math.min(p.length - 1, i + 2)];
    // Hermite with finite-difference tangents (the control points are not evenly spaced).
    const h = p2[0] - p1[0];
    const m1 = p1 === p0 ? (p2[c] - p1[c]) / h : (p2[c] - p0[c]) / (p2[0] - p0[0]);
    const m2 = p3 === p2 ? (p2[c] - p1[c]) / h : (p3[c] - p1[c]) / (p3[0] - p1[0]);
    const k2 = k * k;
    const k3 = k2 * k;
    return (2 * k3 - 3 * k2 + 1) * p1[c] + (k3 - 2 * k2 + k) * h * m1 + (3 * k2 - 2 * k3) * p2[c] + (k3 - k2) * h * m2;
  };
  // The reference photo shows an egg-carrying female. The slimmer trunk and tapering abdomen are set by eye.
  const top = at(1) - def.crouch;
  const bottom = at(2) - def.crouch;
  const taper = 1 - 0.1 * smooth(s, 0.45, 0.72);
  const cut = (top - bottom) * (1 - def.slim * taper);
  return { top: top - cut * 0.62, bottom: bottom + cut * 0.38, half: at(3) * (def.slim - 0.06) * taper };
}

/** Knee position for a two-segment limb bending towards `bend`. */
function knee(hip: THREE.Vector3, foot: THREE.Vector3, upper: number, lower: number, bend: THREE.Vector3) {
  const axis = foot.clone().sub(hip);
  const d = Math.min(axis.length(), (upper + lower) * 0.999);
  axis.normalize();
  const along = (upper * upper + d * d - lower * lower) / (2 * d);
  const h = Math.sqrt(Math.max(0, upper * upper - along * along));
  const b = bend.clone().addScaledVector(axis, -bend.dot(axis)).normalize();
  return hip.clone().addScaledVector(axis, along).addScaledVector(b, h);
}

export function buildAnatomy(def: SpeciesDef, coarse = false): Anatomy {
  const L = def.length;
  const rand = mulberry32(def.id.length * 977 + 5);
  const joints: JointDef[] = [];
  const joint = (name: string, parent: number, at: THREE.Vector3) => joints.push({ name, parent, at: at.clone() }) - 1;
  const b: Record<Role, Builder> = {
    organ: new Builder(coarse), shell: new Builder(coarse), limb: new Builder(coarse), fan: new Builder(coarse), eye: new Builder(coarse), eggs: new Builder(coarse),
  };

  /** Point on the body: t 0 dorsal → 1 ventral, side -1..1. */
  const surf = (s: number, t: number, side = 0) => {
    const p = sampleProfile(def, s);
    const v = Math.abs(1 - 2 * t);
    return V(side * p.half * Math.pow(Math.max(0, 1 - Math.pow(v, 2.1)), 1 / 2.1) * L, (p.top + (p.bottom - p.top) * t) * L, (PIVOT - s) * L);
  };
  const rigid = (bone: number): Skin => () => [bone, bone, 0];

  // --- Skeleton of the trunk ------------------------------------------------------------------
  const body = joint(jointName.body, -1, surf(PIVOT, 0.5));
  const abdomen: number[] = [];
  for (let i = 0; i < ABDOMEN_SEGMENTS; i++) abdomen.push(joint(jointName.abdomen(i + 1), i ? abdomen[i - 1] : body, surf(ABDOMEN[i], 0.4)));
  const telson = joint(jointName.telson, abdomen[ABDOMEN_SEGMENTS - 1], surf(ABDOMEN[ABDOMEN_SEGMENTS], 0.5));

  // --- Exoskeleton: overlapping plates --------------------------------------------------------
  const plate = (s0: number, s1: number, bone: number, grow: (u: number, t: number) => number, lobe: (u: number, t: number) => number, carapace = false) => {
    const rows = b.shell.steps(Math.max(9, Math.round((s1 - s0) * 130)), 5);
    const n = b.shell.steps(48, 20);
    const base = b.shell.pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      const u = r / rows;
      for (let k = 0; k < n; k++) {
        const phi = (k / n) * Math.PI * 2;
        const t = 0.5 - 0.5 * Math.sign(Math.cos(phi)) * Math.pow(Math.abs(Math.cos(phi)), 2 / 2.1);
        const s = Math.min(0.999, s0 + (s1 - s0) * u + lobe(u, t));
        const p = sampleProfile(def, s);
        const cy = (p.top + p.bottom) / 2;
        const cap = carapace ? Math.pow(smooth(u, -0.004, 0.13), 0.5) : 1;
        const g = grow(u, t) * cap;
        const x = p.half * Math.sign(Math.sin(phi)) * Math.pow(Math.abs(Math.sin(phi)), 2 / 2.1) * g;
        let y = cy + (0.5 - t) * (p.top - p.bottom) * g;
        // The branchiostegites end in free edges; between them the sternum is recessed and carries the legs.
        if (carapace) y += 0.026 * smooth(t, 0.9, 0.99) * smooth(1 - Math.abs(x) / p.half, 0.22, 0.5) * smooth(u, 0.22, 0.4);
        b.shell.vertex(V(x * L, y * L, (PIVOT - s) * L), s, 1 - t, [bone, bone, 0]);
      }
    }
    b.shell.stitch(base, rows, n, true);
  };
  // Carapace: smooth, with a faint cervical groove and a free hind margin that is cut back dorsally.
  plate(0.095, CARAPACE_END, body,
    (u, t) => 1.012 + 0.016 * smooth(u, 0.9, 0.98) - 0.014 * Math.exp(-(((u - 0.36 - 0.2 * t) / 0.035) ** 2)),
    (u, t) => u * u * 0.018 * Math.sin(Math.PI * t), true);
  for (let i = 0; i < ABDOMEN_SEGMENTS; i++) {
    // Rounded pleura hang from the flanks; the second one overlaps both neighbours (a caridean hallmark).
    const second = i === 1;
    const flap = i < 5 ? 1 : 0.2;
    plate(ABDOMEN[i] - 0.014, ABDOMEN[i + 1] + 0.012, abdomen[i],
      (u, t) => 0.965 + 0.062 * smooth(u, 0, 0.75) - 0.014 * smooth(u, 0.92, 1) + (second ? 0.045 : 0.012) * smooth(t, 0.5, 0.85) * flap,
      (u, t) => {
        const f = smooth(t, 0.45, 0.75) * flap;
        return f * ((second ? 0.022 : 0.014) * u * u - (second ? 0.02 : 0) * (1 - u) * (1 - u)) - 0.01 * u * u * smooth(t, 0.85, 1);
      });
  }
  // Telson: narrow tapering spike between the uropods.
  plate(ABDOMEN[6] - 0.012, 1, telson, (u) => (1 - 0.35 * smooth(u, 0, 0.35)) * Math.sqrt(Math.max(0.02, 1 - Math.pow(u, 7))), () => 0);

  // Rostrum: laterally compressed, toothed blade rising from the dorsal midline.
  {
    const base = b.shell.pos.length / 3;
    const s1 = 0.2;
    const rows = b.shell.steps(44, 15);
    const root = surf(s1, 0).y / L;
    const orbit = surf(0.125, 0).y / L;
    for (let r = 0; r <= rows; r++) {
      const u = r / rows; // 0 rear → 1 tip
      const s = s1 + (def.rostrumTip - s1) * u;
      const behind = s > 0.125;
      const ridge = behind ? surf(s, 0).y / L : orbit + def.rostrumRise * ((0.125 - s) / 0.125);
      const depth = 0.019 * Math.pow(1 - u, 0.75) + 0.0008;
      const crest = (behind ? 0.004 * smooth(u, 0, 0.35) : 0.004) * (1 - u * 0.7);
      const teeth = u > 0.12 && u < 0.93 ? 0.0036 * (1 - ((u * 15) % 1)) * (1 - u * 0.5) : 0;
      const top = V(0, (Math.min(ridge, root + 0.02) + crest + teeth) * L, (PIVOT - s) * L);
      const w = 0.0052 * Math.pow(1 - u, 0.6) * L;
      const mid = top.y - depth * 0.55 * L;
      const uvS = 0.1 + 0.05 * (1 - u);
      b.shell.vertex(top, uvS, 1, [body, body, 0]);
      b.shell.vertex(V(w, mid, top.z), uvS, 0.9, [body, body, 0]);
      b.shell.vertex(V(0, top.y - depth * L, top.z), uvS, 0.8, [body, body, 0]);
      b.shell.vertex(V(-w, mid, top.z), uvS, 0.9, [body, body, 0]);
    }
    // Rows advance towards the head here, so the winding is mirrored.
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < 4; k++) {
        const a = base + r * 4 + k;
        const c = base + r * 4 + ((k + 1) % 4);
        b.shell.idx.push(a, a + 4, c, c, a + 4, c + 4);
      }
    }
  }

  // --- Internal organs, visible through translucent shells ------------------------------------
  const mid = surf(0.25, 0.42);
  b.organ.ellipsoid(mid, V(0.023 * L, 0.032 * L, 0.062 * L), body, 0);
  b.organ.ellipsoid(surf(0.19, 0.38), V(0.014 * L, 0.019 * L, 0.028 * L), body, 0.5);
  b.organ.tube((u) => surf(0.31 + u * 0.54, 0.2), (u) => (0.0062 - 0.003 * u) * L * (1 + 0.25 * Math.sin(u * 60)), 60, 7, (u) => {
    const s = 0.31 + u * 0.54;
    let i = -1;
    while (i < 5 && s > ABDOMEN[i + 1]) i++;
    if (i < 0) return [body, abdomen[0], smooth(s, 0.36, ABDOMEN[0]) * 0.5];
    const next = Math.min(5, i + 1);
    return [abdomen[i], abdomen[next], 0.5 * smooth(s, ABDOMEN[i + 1] - 0.03, ABDOMEN[i + 1])];
  }, 1);

  // Knead the organs into irregular lobes; the gut only gets slightly uneven.
  for (let i = 0; i < b.organ.pos.length; i += 3) {
    const [x, y, z] = [b.organ.pos[i] / L, b.organ.pos[i + 1] / L, b.organ.pos[i + 2] / L];
    const lump = b.organ.uv[(i / 3) * 2 + 1] < 0.9 ? 1 : 0.25;
    b.organ.pos[i + 1] += (Math.sin(z * 170 + x * 90) * 0.0045 + Math.sin(z * 71 - x * 130) * 0.006) * lump * L;
    b.organ.pos[i] += Math.sin(z * 120 + y * 150) * 0.003 * lump * L;
  }

  // --- Tail fan ---------------------------------------------------------------------------------
  const sideSign = (s: Side) => (s === 'L' ? 1 : -1);
  for (const s of SIDES) {
    const sx = sideSign(s);
    const root = surf(0.885, 0.62, sx * 0.7);
    const uro = joint(jointName.uropod(s), telson, root);
    for (const [yaw, len, w] of [[0.2, 0.122, 0.044], [0.5, 0.126, 0.054]]) {
      const along = V(sx * Math.sin(yaw), -0.42, -Math.cos(yaw)).normalize();
      const across = V(Math.cos(yaw), -0.28 * sx, sx * Math.sin(yaw)).normalize();
      b.fan.leaf(root.clone().add(V(0, (yaw - 0.3) * -0.02 * L, 0)), along, across, len * L, w * L, uro, 0.03);
    }
  }

  // --- Eyes: glossy cornea on a short movable-looking stalk ---------------------------------------
  for (const s of SIDES) {
    const sx = sideSign(s);
    const from = surf(0.135, 0.42, sx * 0.35);
    const to = V(sx * 0.029 * L, (surf(0.12, 0.3).y / L + 0.002) * L, (PIVOT - 0.112) * L);
    const stalk = b.shell.uv.length;
    b.shell.tube((u) => from.clone().lerp(to, u), (u) => (0.008 + 0.005 * u) * L, 5, 12, rigid(body));
    // Eye stalks take the shell color of the head.
    for (let k = stalk; k < b.shell.uv.length; k += 2) { b.shell.uv[k] = 0.13; b.shell.uv[k + 1] = 0.6; }
    b.eye.ellipsoid(to.clone().add(V(sx * 0.004 * L, 0.001 * L, 0.002 * L)), V(0.0155 * L, 0.0162 * L, 0.0162 * L), body, 0, 18, 28);
  }

  // --- Antennae, antennules and antennal scale ----------------------------------------------------
  const flagellum = (bones: number[], base: THREE.Vector3, pts: THREE.Vector3[], r0: number, tag: number) => {
    const curve = new THREE.CatmullRomCurve3([base, ...pts]);
    b.limb.tube((u) => curve.getPoint(u), (u) => r0 * L * (0.16 + 0.84 * Math.pow(1 - u, 1.3)), 44, 5, (u) => {
      const f = u * bones.length;
      const i = Math.min(bones.length - 1, Math.floor(f));
      const k = f - i;
      return k < 0.5 ? [bones[Math.max(0, i - 1)], bones[i], 0.5 + k] : [bones[i], bones[Math.min(bones.length - 1, i + 1)], k - 0.5];
    }, tag);
  };
  for (const s of SIDES) {
    const sx = sideSign(s);
    // Second antenna: stout peduncle, then a flagellum about as long as the animal.
    const root = V(sx * 0.02 * L, surf(0.13, 0.78).y, (PIVOT - 0.125) * L);
    const ped = root.clone().add(V(sx * 0.012 * L, 0.004 * L, 0.055 * L));
    b.limb.tube((u) => root.clone().lerp(ped, u), (u) => (0.009 - 0.004 * u + 0.0012 * Math.sin(u * 19)) * L, 12, 9, rigid(body), 2);
    const A = def.antenna * L;
    const pts = [V(0.07, 0.07, 0.19), V(0.24, 0.17, 0.32), V(0.47, 0.22, 0.3), V(0.68, 0.18, 0.12)].map((p) => ped.clone().add(V(sx * p.x * A, p.y * A, p.z * A)));
    const bones: number[] = [];
    const curve = new THREE.CatmullRomCurve3([ped, ...pts]);
    for (let i = 1; i <= ANTENNA_SEGMENTS; i++) bones.push(joint(jointName.antenna(s, i), i === 1 ? body : bones[i - 2], curve.getPoint((i - 1) / ANTENNA_SEGMENTS)));
    flagellum(bones, ped, pts, 0.0034, 3);
    b.fan.leaf(root.clone().add(V(sx * 0.006 * L, 0.003 * L, 0.008 * L)), V(sx * 0.16, 0.05, 1).normalize(), V(1, 0.25 * sx, 0).normalize(), 0.098 * L, 0.03 * L, body, 0);

    // First antenna: three-part peduncle carrying two shorter flagella.
    const r2 = V(sx * 0.011 * L, surf(0.12, 0.45).y, (PIVOT - 0.11) * L);
    const p2 = r2.clone().add(V(sx * 0.005 * L, 0.006 * L, 0.075 * L));
    b.limb.tube((u) => r2.clone().lerp(p2, u), (u) => (0.0072 - 0.0032 * u + 0.001 * Math.sin(u * 19)) * L, 14, 9, rigid(body), 2);
    const N = def.antennule * L;
    const outer = [V(0.08, 0.2, 0.35), V(0.22, 0.38, 0.62), V(0.4, 0.5, 0.78)].map((p) => p2.clone().add(V(sx * p.x * N, p.y * N, p.z * N)));
    const inner = [V(0.04, 0.03, 0.35), V(0.1, 0.02, 0.65), V(0.2, -0.05, 0.85)].map((p) => p2.clone().add(V(sx * p.x * N, p.y * N, p.z * N)));
    const nb: number[] = [];
    for (let i = 1; i <= ANTENNULE_SEGMENTS; i++) nb.push(joint(jointName.antennule(s, i), i === 1 ? body : nb[i - 2], i === 1 ? p2 : outer[0].clone().lerp(inner[0], 0.5)));
    flagellum(nb, p2, outer, 0.003, 3);
    flagellum(nb, p2, inner, 0.0027, 3);
  }

  // --- Thoracic legs --------------------------------------------------------------------------------
  const R = def.legRadius * L;
  const bristle = (at: THREE.Vector3, dir: THREE.Vector3, len: number, bone: number) =>
    !coarse && b.limb.tube((u) => at.clone().addScaledVector(dir, u * len), (u) => R * 0.13 * (1.05 - u), 1, 3, rigid(bone), 4);
  // Coxae sit side by side on the sternum, in the hind half of the carapace. Pairs 3-5 leave the shell at 0.83, 0.90
  // and 0.98 of the carapace length in the reference photo; pairs 1-2 are hidden there and placed by eye.
  const hipS = [0.262, 0.293, 0.325, 0.362, 0.392];
  /** One podomere: slightly swollen at both articulations. uv.x runs 0..1 over each podomere. */
  const podomere = (a: THREE.Vector3, z: THREE.Vector3, r0: number, r1: number, skin: Skin, tag: number) =>
    b.limb.tube((u) => a.clone().lerp(z, u), (u) => {
      const end = Math.exp(-((u / 0.07) ** 2)) + Math.exp(-(((1 - u) / 0.07) ** 2));
      const round = Math.sqrt(Math.min(1, 0.25 + 12 * u)) * Math.sqrt(Math.min(1, 0.25 + 12 * (1 - u)));
      return R * (r0 + (r1 - r0) * u + 0.13 * end) * round;
    }, 14, 9, skin, tag);
  for (const s of SIDES) {
    const sx = sideSign(s);
    // Third maxilliped: hangs under the mouth and never quite stops moving.
    const jaw = surf(0.2, 0.93, sx * 0.4);
    const mb = joint(jointName.maxilliped(s), body, jaw);
    const mPath = new THREE.CatmullRomCurve3([jaw, jaw.clone().add(V(sx * 0.012, -0.03, 0.03).multiplyScalar(L)), jaw.clone().add(V(sx * 0.004, -0.045, 0.085).multiplyScalar(L))]);
    b.limb.tube((u) => mPath.getPoint(u), (u) => R * (0.95 - 0.55 * u), 16, 7, rigid(mb), 0.5);
    for (let i = 0; i < 10; i++) bristle(mPath.getPoint(0.5 + i * 0.05), V(-sx * 0.35, -0.8, 0.45).normalize(), 0.014 * L, mb);

    for (let pair = 1; pair <= LEG_PAIRS; pair++) {
      const claw = pair <= 2;
      const hip = surf(hipS[pair - 1], 1, sx * 0);
      hip.x = sx * (claw ? 0.014 : 0.02) * L;
      hip.y += 0.021 * L;
      const w = pair - 3;
      const tip = claw
        ? V(sx * (pair === 1 ? 0.026 : 0.048) * L, 0.004 * L, (PIVOT - (pair === 1 ? 0.165 : 0.185)) * L)
        : V(sx * [0.125, 0.155, 0.13][w] * L, 0, (PIVOT - [0.2, 0.335, 0.5][w]) * L);
      // Upper = coxa…merus, lower = carpus + propodus + dactylus. The main knee is the merus–carpus joint.
      const upper = (claw ? [0.068, 0.082][pair - 1] : [0.175, 0.148, 0.15][w]) * L;
      const lower = (claw ? [0.078, 0.105][pair - 1] : [0.15, 0.16, 0.178][w]) * L;
      const bend = claw ? V(sx * 0.6, 0.1, 0.8) : V(sx, 0.4, [0.5, 0.05, -0.45][w]);
      const k = knee(hip, tip, upper, lower, bend);
      const reach = tip.clone().sub(k);
      const ankle = k.clone().addScaledVector(reach, claw ? [0.42, 0.55][pair - 1] : 0.83);
      const j1 = joint(jointName.leg(pair, s, 1), body, hip);
      const j2 = joint(jointName.leg(pair, s, 2), j1, k);
      const j3 = joint(jointName.leg(pair, s, 3), j2, ankle);
      joint(jointName.legTip(pair, s), j3, tip);
      const tag = pair * 0.1 + (sx > 0 ? 0 : 0.05);

      // Coxa and basis drop from the sternum, the short ischium turns outwards, then the long merus.
      const out = k.clone().sub(hip);
      const sag = bend.clone().addScaledVector(out, -bend.dot(out) / out.lengthSq()).normalize();
      const basis = hip.clone().addScaledVector(out, 0.13).addScaledVector(sag, -0.007 * L);
      const ischium = hip.clone().addScaledVector(out, 0.34).addScaledVector(sag, -0.006 * L);
      podomere(hip, basis, 1.45, 1.2, rigid(j1), tag);
      podomere(basis, ischium, 1.05, 0.98, rigid(j1), tag + 0.01);
      podomere(ischium, k, 1.0, 0.84, rigid(j1), tag + 0.02);
      const fwd = reach.clone().normalize();
      const lowSkin: Skin = (u) => [j2, j1, 0.3 * Math.max(0, 1 - u * 10)];

      if (claw) {
        // Carpus widens towards the chela (cup-shaped on the first pair, slender on the second).
        podomere(k, ankle, pair === 1 ? 0.62 : 0.5, pair === 1 ? 1.15 : 0.85, lowSkin, tag + 0.03);
        const across = V(1, 0, 0).addScaledVector(fwd, -fwd.x).normalize();
        const palm = ankle.clone().lerp(tip, 0.42);
        podomere(ankle, palm, 1.1, 1.35, rigid(j3), tag + 0.04);
        // Two spooned fingers, each ending in the brush used to sweep up biofilm.
        for (const f of [-1, 1]) {
          const start = palm.clone().addScaledVector(across, f * R * 0.65);
          const end = tip.clone().addScaledVector(across, f * R * 0.7);
          b.limb.tube((u) => start.clone().lerp(end, u), (u) => R * (0.62 + 0.18 * Math.sin(u * 2.6) - 0.3 * u), 7, 6, rigid(j3), tag + 0.05);
          for (let i = 0; i < 11; i++) {
            const a = (i / 11) * Math.PI * 2;
            const dir = fwd.clone().addScaledVector(across, Math.cos(a) * 0.4).add(V(0, 0, Math.sin(a) * 0.4)).normalize();
            bristle(end.clone().addScaledVector(fwd, -R * 0.4), dir, 0.022 * L, j3);
          }
        }
      } else {
        // Carpus and propodus meet at a slight angle; the propodus is about three times the dactylus.
        const wrist = k.clone().addScaledVector(reach, 0.32).addScaledVector(sag, 0.007 * L);
        podomere(k, wrist, 0.74, 0.76, lowSkin, tag + 0.03);
        podomere(wrist, ankle, 0.68, 0.52, rigid(j2), tag + 0.04);
        b.limb.tube((u) => ankle.clone().lerp(tip, u).addScaledVector(sag, Math.sin(u * Math.PI) * 0.0025 * L), (u) => R * (0.5 - 0.42 * u), 7, 6, rigid(j3), tag + 0.05);
        for (let i = 0; i < 6; i++) bristle(wrist.clone().lerp(ankle, 0.1 + i * 0.16), fwd.clone().multiplyScalar(0.8).addScaledVector(sag, -0.6).normalize(), 0.008 * L, j2);
      }
    }
  }

  // --- Swimmerets -------------------------------------------------------------------------------------
  for (let pair = 1; pair <= PLEOPOD_PAIRS; pair++) {
    const sm = (ABDOMEN[pair - 1] + ABDOMEN[pair]) / 2;
    const len = [0.07, 0.078, 0.078, 0.07, 0.056][pair - 1] * L;
    for (const s of SIDES) {
      const sx = sideSign(s);
      const root = surf(sm, 0.95, sx * 0.45);
      root.y += 0.006 * L;
      const j = joint(jointName.pleopod(pair, s), abdomen[pair - 1], root);
      const along = V(sx * 0.12, -1, -0.5).normalize();
      b.limb.tube((u) => root.clone().addScaledVector(along, u * len * 0.42), (u) => R * (1.1 - 0.4 * u), 6, 7, rigid(j), 0.9);
      const base = root.clone().addScaledVector(along, len * 0.36);
      const paddle = joint(jointName.paddle(pair, s), j, base);
      b.fan.leaf(base, along, V(0.85, 0, 0.5 * sx).normalize(), len * 0.72, 0.027 * L, paddle, 0.12 * sx, j);
      b.fan.leaf(base, V(-sx * 0.05, -1, -0.8).normalize(), V(0.85, 0, 0.3 * sx).normalize(), len * 0.6, 0.02 * L, paddle, 0.1 * sx, j);
    }
  }

  // --- Egg clutch, only shown on berried females ---------------------------------------------------------
  const eggCount = Math.min(150, Math.round(0.013 / (def.eggSize * def.eggSize)));
  for (let i = 0; i < eggCount; i++) {
    const s = 0.42 + rand() * 0.25;
    const hang = Math.sin(((s - 0.4) / 0.29) * Math.PI);
    const side = (rand() * 2 - 1) * 0.8;
    const c = surf(s, 0.97, side);
    c.x = side * 0.034 * L;
    c.y -= (rand() * 0.034 * hang * (1 - side * side * 0.5) - 0.005) * L;
    let seg = 0;
    while (seg < 4 && s > ABDOMEN[seg + 1]) seg++;
    b.eggs.ellipsoid(c, V(0.8, 0.8, 1).multiplyScalar(def.eggSize * 0.5 * L), abdomen[seg], rand(), 7, 9);
  }

  const geometry = {} as Record<Role, THREE.BufferGeometry>;
  for (const role of Object.keys(b) as Role[]) geometry[role] = b[role].build();
  return { joints, geometry };
}
