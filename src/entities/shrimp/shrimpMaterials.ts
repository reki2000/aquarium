import * as THREE from 'three/webgpu';
import {
  abs, attribute, cross, dFdx, dFdy, dot, float, floor, fract, hash, mix, mx_noise_float, mx_worley_noise_float,
  normalViewGeometry, positionView, positionViewDirection, pow, sign, sin, smoothstep, texture, uniform, uv, vec2, vec3,
} from 'three/tsl';
import type { Role } from './anatomy';
import { SPECIES, type SpeciesId } from './species';

export type ShrimpMaterials = Record<Exclude<Role, 'organ'>, THREE.Material> & { organ: THREE.Material | null };

/** Unrolled side photo of a cherry shrimp (tools/shrimp-profile/extract.mjs), uv = (s along body, dorsal → ventral). */
let sideTexture: THREE.Texture | null = null;
function getSideTexture() {
  if (!sideTexture) {
    sideTexture = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}assets/shrimp/cherry-side.png`);
    sideTexture.colorSpace = THREE.SRGBColorSpace;
    sideTexture.anisotropy = 8;
  }
  return sideTexture;
}

/** Global look controls (debug GUI): 1 = defaults. */
export const shrimpLook = {
  /** Transmission and Beer–Lambert distance: higher = glassier. */
  clarity: uniform(1),
  /** Fine relief of the cuticle: higher = rougher. */
  grain: uniform(1),
  /** Chromatophore coverage: higher = denser pigment. */
  pigment: uniform(1),
};

/** Individual traits, fetched from the mesh being drawn so that a species shares its materials. */
const trait = (key: 'seed' | 'grade'): any =>
  (uniform(0.5) as any).onObjectUpdate(({ object }: { object: THREE.Object3D }) => object.userData.look?.[key] ?? 0.5);

const cache = new Map<SpeciesId, ShrimpMaterials>();

export function getShrimpMaterials(id: SpeciesId): ShrimpMaterials {
  const hit = cache.get(id);
  if (hit) return hit;

  const seed = trait('seed');
  const grade = trait('grade');
  const pigmentGain = shrimpLook.pigment;
  const clarity = shrimpLook.clarity;

  // Rest-pose position in body lengths: patterns stay glued to the shell while it bends.
  const p: any = (attribute('position', 'vec3') as any).div(SPECIES[id].length);
  const q: any = p.add(vec3(seed.mul(17.3), seed.mul(5.1), seed.mul(9.7)));
  const s: any = uv().x; // 0 rostrum → 1 telson
  const t: any = float(1).sub(uv().y); // 0 dorsal → 1 ventral
  const n01 = (v: any, f: number): any => mx_noise_float(v.mul(f)).mul(0.5).add(0.5);
  /** Fine chromatophore dots: 1 at cell centers. */
  const dots = (f: number, size: number): any => smoothstep(size, size * 0.45, mx_worley_noise_float(q.mul(f)));
  const facing: any = normalViewGeometry.dot(positionViewDirection).abs();
  const rim = pow(float(1).sub(facing), 2.5);
  // Dark hairline where one plate's hind edge overlaps the next.
  const seam = ABDOMEN_EDGES.reduce((acc: any, e) => acc.add(smoothstep(0.0045, 0.0005, abs(s.sub(e)))), float(0)).clamp(0, 1);

  // Thin free edges of the carapace and pleura hold no muscle and little pigment: they are the clearest part.
  const margin = smoothstep(0.76, 0.96, t.add(mx_noise_float(q.mul(14)).mul(0.06)));

  // Transmitted light is multiplied by the base color, so clear tissue needs a nearly white one. How milky
  // it looks is set by the share that is not transmitted; pigment acts as a colored film in front.
  let color: any;
  let scatter: any;
  let transmission: any = null;
  let attenuation: any = vec3(1);
  let roughness: any = float(0.3);
  let limbColor: any;
  let limbClear: any;
  let fanColor: any;
  let fanClear: any;
  let organ: THREE.Material | null = null;
  let eggColor: any;

  const along: any = uv().x;
  const tag: any = uv().y;
  const isLeg = smoothstep(1.2, 1.0, tag);
  const isFlagellum = smoothstep(2.5, 2.7, tag);
  /** Pigment bands around the podomeres. */
  const legBand = (f: number): any => smoothstep(0.1, 0.55, sin(along.mul(f).add(tag.mul(37)).add(seed.mul(6))).add(mx_noise_float(q.mul(70)).mul(0.9)));

  if (id === 'cherry') {
    const photo: any = texture(getSideTexture(), vec2(s.clamp(0.13, 0.97), uv().y.clamp(0.06, 0.94))).rgb;
    const luma = dot(photo, vec3(0.2126, 0.7152, 0.0722));
    const patch = n01(q, 13).mul(0.6).add(n01(q, 34).mul(0.4));
    // Layers of red chromatophores; gaps show paler, slightly orange tissue, most of it low on the flanks.
    const cover = smoothstep(0.7, 0.42, patch.add(t.mul(0.3)).sub(grade.mul(0.36)).add(margin.mul(0.2)).sub(pigmentGain.sub(1).mul(0.3)));
    const speck = dots(120, 0.42).mul(0.55).add(dots(58, 0.4).mul(0.45));
    const deep = mix(vec3(0.42, 0.012, 0.007), vec3(0.17, 0.004, 0.003), smoothstep(0.35, 0.68, n01(q, 21).mul(0.6).add(n01(q, 80).mul(0.4))));
    const tissue = mix(vec3(0.86, 0.42, 0.28), vec3(0.8, 0.3, 0.14), luma.mul(3).clamp(0, 1));
    const red = deep.mul(luma.mul(1.7).add(0.62).clamp(0.55, 1.35));
    // Pale flecks on the back of the plates, as on the reference animals.
    const fleck = smoothstep(0.66, 0.8, n01(q, 90)).mul(smoothstep(0.85, 0.3, t)).mul(0.4);
    color = mix(mix(tissue, red, cover.max(speck.mul(grade.mul(0.5).add(0.45)))), vec3(0.7, 0.34, 0.24), fleck).mul(float(1).sub(seam.mul(0.6)));
    color = mix(color, color.mul(1.35).add(vec3(0.03, 0.006, 0.004)), rim);
    transmission = float(0.7).sub(cover.mul(0.42)).sub(speck.mul(0.1)).sub(grade.mul(0.06)).sub(fleck.mul(0.8)).add(margin.mul(0.12)).mul(clarity).clamp(0, 1);
    attenuation = vec3(0.95, 0.5, 0.36);
    scatter = mix(vec3(0.05, 0.016, 0.008), vec3(0.24, 0.014, 0.007), cover);
    roughness = float(0.27).add(patch.mul(0.12));
    organ = viscera(vec3(0.022, 0.006, 0.004), vec3(0.2, 0.05, 0.01), vec3(0.018, 0.007, 0.004));
    const band = legBand(8).mul(grade.mul(0.5).add(0.5));
    limbColor = mix(vec3(0.88, 0.5, 0.38), vec3(0.45, 0.02, 0.01), mix(band.max(grade.mul(0.45)), float(0.55), isFlagellum));
    limbClear = float(0.7).sub(band.mul(0.42)).sub(isFlagellum.mul(0.4));
    fanColor = mix(vec3(0.92, 0.6, 0.5), vec3(0.55, 0.05, 0.03), dots(75, 0.5).mul(0.6).add(grade.mul(0.35)));
    fanClear = float(0.62).sub(grade.mul(0.2));
    eggColor = mix(vec3(0.42, 0.24, 0.03), vec3(0.2, 0.17, 0.03), hash(tag.mul(913)));
  } else if (id === 'amano') {
    // Lateral rows of red-brown dashes; elongated (female) towards the belly, dot-like above.
    const row = (rows: number, freq: number, thick: number, density: number, offset: number): any => {
      const r = t.mul(rows).add(mx_noise_float(q.mul(9)).mul(0.16)).add(offset);
      const lane = floor(r);
      const x = s.mul(freq).add(hash(lane.add(seed.mul(31)).add(offset * 7)).mul(9));
      const cell = floor(x);
      const h = hash(cell.mul(13.7).add(lane.mul(57.3)).add(seed.mul(101)).add(offset * 3));
      const len = h.mul(h).mul(0.2).add(mix(float(0.02), float(0.1), t));
      const dx = abs(fract(x).sub(0.5)).sub(len).max(0).mul(rows / freq * 2.2);
      const dy = fract(r).sub(0.5).mul(1.25);
      const d = vec2(dx, dy).length().add(mx_noise_float(q.mul(85)).mul(0.09));
      return smoothstep(thick, thick * 0.55, d).mul(smoothstep(1 - density, 1.02 - density, hash(cell.mul(3.1).add(lane.mul(17.9)).add(seed.mul(77)))));
    };
    const flank = smoothstep(0.1, 0.2, t).mul(smoothstep(0.95, 0.85, t)).mul(smoothstep(0.12, 0.17, s)).mul(smoothstep(0.93, 0.88, s));
    const dashes = row(7, 21, 0.27, 0.58, 0).max(row(12, 40, 0.24, 0.3, 0.5).mul(0.75)).mul(flank);
    const fine = dots(125, 0.3);
    const stripe = smoothstep(0.055, 0.02, t).mul(smoothstep(0.2, 0.3, s)); // pale dorsal line
    const brown = mix(vec3(0.095, 0.018, 0.007), vec3(0.03, 0.01, 0.007), n01(q, 15));
    const body = mix(vec3(0.62, 0.68, 0.56), vec3(0.72, 0.68, 0.52), n01(q, 7));
    const mark = dashes.max(fine.mul(0.7)).mul(pigmentGain).clamp(0, 1);
    color = mix(mix(body, vec3(0.85, 0.72, 0.46), stripe.mul(0.6)), brown, smoothstep(0, 0.4, mark)).mul(float(1).sub(seam.mul(0.15)));
    transmission = float(0.86).sub(smoothstep(0.35, 0.75, n01(q, 6)).mul(0.035)).sub(stripe.mul(0.22)).sub(seam.mul(0.04)).sub(rim.mul(0.1)).add(margin.mul(0.01)).mul(float(1).sub(smoothstep(0.35, 0.9, mark).mul(0.92))).mul(clarity).clamp(0, 1);
    attenuation = vec3(0.86, 0.93, 0.84);
    scatter = vec3(0.03, 0.034, 0.026);
    roughness = float(0.2);
    const joint = smoothstep(0.88, 0.98, along).add(smoothstep(0.1, 0.02, along)).mul(isLeg).clamp(0, 1);
    limbColor = mix(mix(vec3(0.72, 0.76, 0.68), vec3(0.62, 0.24, 0.08), joint.mul(0.55).max(dots(85, 0.3).mul(0.7))), vec3(0.24, 0.09, 0.045), isFlagellum.mul(0.7));
    limbClear = float(0.76).sub(joint.mul(0.3)).sub(isFlagellum.mul(0.45));
    // Dark blotch near the end of each uropod.
    fanColor = mix(vec3(0.92, 0.94, 0.88), vec3(0.1, 0.04, 0.02), dots(70, 0.32).mul(0.8).max(smoothstep(0.17, 0.08, vec2(along.sub(0.5), tag.sub(0.5).mul(0.5)).length()).mul(0.55)));
    fanClear = float(0.72);
    eggColor = mix(vec3(0.07, 0.075, 0.025), vec3(0.12, 0.09, 0.03), hash(tag.mul(913)));

    organ = viscera(vec3(0.012, 0.011, 0.006), vec3(0.085, 0.06, 0.02), vec3(0.016, 0.011, 0.005));
  } else {
    // Porcelain white with saturated red saddles; edges are irregular and individually different.
    const wob = mx_noise_float(q.mul(11)).mul(0.024).add(mx_noise_float(q.mul(37)).mul(0.012)).add(mx_noise_float(q.mul(95)).mul(0.007)).add(mx_noise_float(q.mul(230)).mul(0.007));
    const x = s.add(wob).add(t.sub(0.5).mul(0.02));
    const e = 0.0045;
    const band = (a: any, b: any): any => smoothstep(float(a).sub(e), float(a).add(e), x).mul(smoothstep(float(b).add(e), float(b).sub(e), x));
    const shift = seed.sub(0.5).mul(0.05);
    // Higher grades carry more white: the middle saddles shrink and fade from the belly up.
    const w = float(1).sub(grade);
    const saddle = smoothstep(0.62, 0.52, t.add(wob.mul(4)).sub(w.mul(0.75)));
    const redMask = band(float(0.185).add(shift.mul(0.4)), float(0.355).add(shift))
      .max(band(float(0.5).add(shift), float(0.56).add(shift).add(w.mul(0.045))).mul(saddle))
      .max(band(float(0.7).sub(shift), float(0.765).add(w.mul(0.05))).mul(saddle))
      .max(band(0.87, 0.93).mul(smoothstep(0.35, 0.6, w.add(seed.mul(0.4)))));
    const thin = smoothstep(0.68, 0.82, n01(q, 26)).mul(0.45);
    const speck = dots(110, 0.36);
    const white = mix(vec3(0.6, 0.56, 0.5), vec3(0.5, 0.39, 0.32), n01(q, 18).mul(0.5).add(t.mul(0.3)));
    const red = mix(vec3(0.27, 0.007, 0.006), vec3(0.11, 0.002, 0.003), n01(q, 23)).add(vec3(0.16, 0.05, 0.03).mul(thin));
    const m = redMask.mul(pigmentGain).clamp(0, 1);
    color = mix(mix(white, vec3(0.6, 0.12, 0.07), speck.mul(0.22).mul(smoothstep(0.55, 0.95, t))), red, m).mul(float(1).sub(seam.mul(0.3)));
    scatter = mix(vec3(0.28, 0.19, 0.14), vec3(0.36, 0.022, 0.016), m);
    roughness = float(0.26).add(n01(q, 30).mul(0.1));
    // Dense guanine-like white and red hide the body, but the edges and the belly line let light through.
    transmission = margin.mul(0.45).add(m.mul(0.16)).add(0.24).add(rim.mul(0.12)).mul(clarity).clamp(0, 1);
    attenuation = vec3(0.95, 0.78, 0.68);
    const bandLeg = legBand(8);
    limbColor = mix(mix(vec3(0.92, 0.8, 0.74), vec3(0.45, 0.025, 0.018), bandLeg.mul(0.75)), vec3(0.6, 0.2, 0.15), isFlagellum.mul(0.7));
    limbClear = float(0.62).sub(bandLeg.mul(0.4)).sub(isFlagellum.mul(0.4));
    fanColor = mix(vec3(0.9, 0.82, 0.76), vec3(0.42, 0.02, 0.015), smoothstep(0.45, 0.25, along.add(mx_noise_float(q.mul(50)).mul(0.15))).mul(0.85));
    fanClear = float(0.55);
    eggColor = mix(vec3(0.24, 0.09, 0.03), vec3(0.14, 0.05, 0.02), hash(tag.mul(913)));
  }

  // The cuticle is covered in fine pits and bristles, which break up every highlight. They fade before they get
  // smaller than a pixel.
  const footprint: any = dFdx(q).length().max(dFdy(q).length());
  const relief = (f: number, height: number): any => mx_noise_float(q.mul(f)).mul(height).mul(smoothstep(0.55, 0.2, footprint.mul(f)));
  const bump: any = relief(75, 0.00003).add(relief(190, 0.00003)).mul(id === 'bee' ? 0.3 : 0.85).mul(shrimpLook.grain).toVar();
  const [px, py]: any[] = [dFdx(positionView), dFdy(positionView)];
  const [rx, ry]: any[] = [cross(py, normalViewGeometry), cross(normalViewGeometry, px)];
  const det: any = px.dot(rx);
  const rough = normalViewGeometry.mul(abs(det)).sub(rx.mul(dFdx(bump)).add(ry.mul(dFdy(bump))).mul(sign(det))).normalize();

  /** Wet chitin under water: weak Fresnel at the interface plus light scattered through the tissue. */
  const tissueMaterial = (glow: number) => {
    const m = new THREE.MeshSSSNodeMaterial({ metalness: 0 });
    m.specularIntensity = 0.35;
    m.thicknessDistortionNode = float(0.25);
    m.thicknessAmbientNode = float(0.03);
    m.thicknessAttenuationNode = float(glow);
    m.thicknessPowerNode = float(2.5);
    m.thicknessScaleNode = float(1.2);
    return m;
  };

  const shell = tissueMaterial(0.6);
  shell.colorNode = color;
  shell.roughnessNode = roughness.add(0.28);
  shell.thicknessColorNode = scatter;
  shell.normalNode = rough;
  if (transmission) {
    shell.transmissionNode = transmission;
    // Muscle scatters what shines through, hence a blurred rather than a lens-like view of the background.
    const depth = SPECIES[id].length * 0.035;
    shell.thicknessNode = float(depth).mul(facing.mul(0.85).add(0.15));
    shell.attenuationColorNode = attenuation;
    shell.attenuationDistanceNode = float(depth).mul(clarity.max(0.05));
    shell.iorNode = float(1.25);
    shell.roughnessNode = float(id === 'amano' ? 0.52 : 0.58);
  }

  const membrane = (c: any, clear: any, glow: any) => {
    const m = tissueMaterial(0.8);
    m.colorNode = c;
    m.roughnessNode = float(0.55);
    m.thicknessColorNode = glow;
    m.transmissionNode = clear.mul(clarity).clamp(0, 1);
    m.thicknessNode = float(0.0002);
    m.iorNode = float(1.08);
    return m;
  };
  const limb = membrane(limbColor, limbClear, limbColor.mul(0.7));
  // Fine rays fan out over the uropods and end in a pale fringe of setae.
  const ray = smoothstep(0.55, 1, abs(sin(tag.sub(0.5).mul(46)))).mul(0.25);
  const fringe = smoothstep(0.86, 1, along).max(smoothstep(0.42, 0.5, abs(tag.sub(0.5))));
  const fan = membrane(mix(fanColor, vec3(0.55, 0.48, 0.41), fringe.mul(0.5).add(ray)), fanClear.add(fringe.mul(0.25)), fanColor.mul(0.7));
  fan.side = THREE.DoubleSide;

  const eye = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.03 });
  // Pseudopupil: near-black facing the viewer, brown towards the limb of the cornea.
  eye.colorNode = mix(vec3(0.004, 0.003, 0.003), vec3(0.11, 0.055, 0.03), pow(float(1).sub(facing), 2.2));

  const eggs = tissueMaterial(0.9);
  eggs.colorNode = eggColor;
  eggs.roughnessNode = float(0.22);
  eggs.thicknessColorNode = eggColor.mul(1.6);

  const mats: ShrimpMaterials = { organ, shell, limb, fan, eye, eggs };
  cache.set(id, mats);
  return mats;
}

/** Opaque organs seen through the shell: hepatopancreas (tag 0), stomach (0.5) and gut (1). */
function viscera(liver: THREE.Node<'vec3'>, stomach: THREE.Node<'vec3'>, gut: THREE.Node<'vec3'>) {
  const m = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.6 });
  const tag: any = uv().y;
  const grain = mx_noise_float((attribute('position', 'vec3') as any).mul(1500)).mul(0.35).add(1);
  m.colorNode = mix(mix(liver, stomach, smoothstep(0.3, 0.5, tag)), gut, smoothstep(0.7, 0.9, tag)).mul(grain);
  return m;
}

/** Hind margins of abdominal plates 1–6 in s. */
const ABDOMEN_EDGES = [0.4, 0.467, 0.567, 0.657, 0.722, 0.782];
