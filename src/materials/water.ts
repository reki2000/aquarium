import * as THREE from 'three/webgpu';
import {
  Fn, abs, cameraPosition, cos, exp, float, length, max, min, mix,
  cameraProjectionMatrix, cameraViewMatrix, mrt, normalize, output, positionWorld, pow, reflect, sin, smoothstep, texture, time,
  uniform, uv, vec2, vec3, vec4, viewportSharedTexture,
} from 'three/tsl';
import { TANK, WATER_BOX } from '../config';

/** Live-tunable water optics (bound to the debug GUI). */
export const waterParams = {
  /** Beer–Lambert absorption per meter (r, g, b). Red dies first → green/teal cast. */
  absorption: uniform(new THREE.Vector3(0.8, 0.25, 0.35)),
  /** In-scattered light color (tint of suspended matter). */
  scatterColor: uniform(new THREE.Color(0.08, 0.12, 0.1)),
  scatterDensity: uniform(0.8),
  causticStrength: uniform(1.0),
  causticScale: uniform(3.2),
  causticSpeed: uniform(0.55),
  /** Brightness of the light shafts scattered by suspended matter. */
  shaftStrength: uniform(1),
  /** 0 = no bending at the glass and surface, 1 = real water (n = 1.333). */
  refraction: uniform(1),
  /** Slow shimmer of the image from currents of uneven temperature (exaggerated). */
  shimmer: uniform(1),
  particles: uniform(1),
};

/** Position of the lamp that the light shafts fan out from (set by setupLighting). */
export const shaftOrigin = uniform(new THREE.Vector3(0, 0.78, 0.02));

/**
 * Brightness (about 0..1.6) of the sunbeam-like shaft through a point in the water. The surface ripples focus the
 * light into streaks, so the pattern is evaluated where the ray from the lamp crosses the surface.
 */
export const lightShaft = Fn(([p]: [any]) => {
  const k = float(TANK.waterLevel).sub(shaftOrigin.y).div(min(p.y, TANK.waterLevel - 0.001).sub(shaftOrigin.y));
  const s = shaftOrigin.xz.add(p.xz.sub(shaftOrigin.xz).mul(k));
  const t = time.mul(waterParams.causticSpeed);
  const x = s.x.mul(95).add(sin(s.y.mul(41).add(t.mul(0.7))).mul(1.1)).add(t.mul(0.35));
  const z = s.y.mul(58).add(sin(s.x.mul(37).sub(t.mul(0.6))).mul(1.4)).sub(t.mul(0.28));
  const ridge = pow(sin(x).mul(0.62).add(sin(z.add(x.mul(0.31))).mul(0.38)).mul(0.5).add(0.5), 5);
  const drift = sin(s.x.mul(23).sub(t.mul(0.45)).add(s.y.mul(9))).mul(0.5).add(0.5);
  return ridge.mul(drift.mul(1.3).add(0.3));
});

/** Slope of the water surface at a horizontal position. */
export const surfaceSlope = Fn(([xz]: [any]) => {
  const a = xz.mul(74);
  const b = xz.mul(131);
  return vec2(
    sin(a.x.add(a.y.mul(0.45)).add(time.mul(1.5))).add(sin(b.x.sub(b.y.mul(0.8)).sub(time.mul(2.1))).mul(0.6)),
    sin(a.y.sub(a.x.mul(0.6)).sub(time.mul(1.3))).add(sin(b.y.add(b.x.mul(0.5)).add(time.mul(1.9))).mul(0.6)),
  ).mul(0.03);
});

/** How much of the glass and surface optics apply to the current view (0 to 1); see `updateView`. */
export const view = {
  /** 0 in the water and close to the tank, where the picture is that of a diver, 1 from a distance. */
  outside: uniform(0),
  /** Bending of the picture. Also 0 where two panes, or a pane and the surface, would each show their own copy of the inside. */
  bend: uniform(0),
};

/** Follow the camera. The optics fade in and out, so that nothing jumps while it moves. */
export function updateView(camera: THREE.Vector3) {
  const beyond = camera.toArray().map((c, i) => Math.max(WATER_BOX.min[i] - c, c - WATER_BOX.max[i], 0)).sort((a, b) => b - a);
  view.outside.value = THREE.MathUtils.smoothstep(beyond[0], 0.08, 0.35);
  view.bend.value = view.outside.value * (1 - THREE.MathUtils.smoothstep(beyond[1], 0, 0.1));
}

/** Where a point in the water appears to be, i.e. the point on the glass or surface that its light comes through. */
export function apparentPosition(point: THREE.Vector3, camera: THREE.Vector3, out = new THREE.Vector3()) {
  const p = point.toArray();
  const c = camera.toArray();
  let axis = -1;
  let enter = 0;
  for (let i = 0; i < 3; i++) {
    if (c[i] >= WATER_BOX.min[i] && c[i] <= WATER_BOX.max[i]) continue;
    const t = ((c[i] > WATER_BOX.max[i] ? WATER_BOX.max[i] : WATER_BOX.min[i]) - c[i]) / (p[i] - c[i]);
    if (t > enter && t < 1) [axis, enter] = [i, t];
  }
  out.copy(point);
  if (axis < 0) return out;
  const outside = Math.abs(p[axis] - c[axis]) * enter;
  const inside = Math.abs(p[axis] - c[axis]) * (1 - enter);
  const n = 1 + 0.333 * waterParams.refraction.value * view.bend.value;
  const lateral = point.clone().sub(camera).setComponent(axis, 0);
  const r = lateral.length();
  // Snell's law: bisect the crossing point.
  let [lo, hi] = [0, r];
  for (let i = 0; i < 24; i++) {
    const x = (lo + hi) / 2;
    if (x / Math.hypot(x, outside) < (n * (r - x)) / Math.hypot(r - x, inside)) lo = x;
    else hi = x;
  }
  return out.copy(camera).addScaledVector(lateral, r > 0 ? lo / r : 0).setComponent(axis, c[axis] + (p[axis] - c[axis]) * enter);
}

/**
 * Scene-wide fog node: attenuates each fragment by the length of the camera ray
 * segment that lies inside the water box (slab test), so objects behind the tank
 * are also correctly tinted through the water.
 */
export const underwaterFog = Fn(() => {
  const bmin = vec3(...WATER_BOX.min);
  const bmax = vec3(...WATER_BOX.max);
  const toFrag = positionWorld.sub(cameraPosition);
  const len = length(toFrag);
  const rd = toFrag.div(len);
  // Avoid division by zero on axis-aligned rays.
  const safeRd = rd.add(vec3(1e-6));
  const t0 = bmin.sub(cameraPosition).div(safeRd);
  const t1 = bmax.sub(cameraPosition).div(safeRd);
  const tSmall = min(t0, t1);
  const tLarge = max(t0, t1);
  const tEnter = max(max(max(tSmall.x, tSmall.y), tSmall.z), 0);
  const tExit = min(min(min(tLarge.x, tLarge.y), tLarge.z), len);
  const dist = max(tExit.sub(tEnter), 0);

  const transmittance = exp(waterParams.absorption.negate().mul(dist));
  const inScatter = waterParams.scatterColor.mul(float(1).sub(exp(waterParams.scatterDensity.negate().mul(dist))));
  return vec4(output.rgb.mul(transmittance).add(inScatter), output.a);
});

/**
 * Tileable animated caustic intensity (after the well-known "tileable water caustic"
 * iteration by joltz0r / Dave_Hoskins). Returns roughly 0..1.5 with sharp bright webs.
 */
const causticPattern = Fn(([uvIn, t]: [any, any]) => {
  const TAU = 6.28318530718;
  const p = uvIn.mul(TAU).mod(TAU).sub(250.0).toVar();
  const i = vec2(p).toVar();
  const c = float(1).toVar();
  const inten = 0.005;
  for (let n = 0; n < 5; n++) {
    const tt = t.mul(1 - 3.5 / (n + 1));
    i.assign(p.add(vec2(cos(tt.sub(i.x)).add(sin(tt.add(i.y))), sin(tt.sub(i.y)).add(cos(tt.add(i.x))))));
    c.addAssign(float(1).div(length(vec2(p.x.div(sin(i.x.add(tt)).div(inten)), p.y.div(cos(i.y.add(tt)).div(inten))))));
  }
  c.divAssign(5);
  c.assign(float(1.17).sub(pow(c, 1.4)));
  return pow(abs(c), 8.0);
});

/** One tile of the animated caustic pattern. It is the same for every lit surface, so it is computed once and reused. */
const causticTile = new THREE.RenderTarget(512, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
causticTile.texture.wrapS = causticTile.texture.wrapT = THREE.RepeatWrapping;
causticTile.texture.anisotropy = 4;
causticTile.texture.name = 'caustics';

/** Returns a function that renders the current state of the pattern. */
export function createCaustics(renderer: THREE.WebGPURenderer, size: number) {
  causticTile.setSize(size, size);
  const material = new THREE.NodeMaterial();
  material.fragmentNode = Fn(() => {
    const t = time.mul(waterParams.causticSpeed);
    // Slight RGB offsets fake the dispersion visible in real aquarium caustics.
    return vec4(causticPattern(uv().add(vec2(0.0035, 0)), t), causticPattern(uv(), t), causticPattern(uv().sub(vec2(0.0035, 0)), t), 1);
  })();
  const quad = new THREE.QuadMesh(material);
  quad.name = 'caustics';
  return () => {
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(causticTile);
    quad.render(renderer);
    renderer.setRenderTarget(target);
  };
}

/** Projected light color for the top spot light (SpotLight.colorNode). */
export const causticLightColor = Fn(([lightCoord]: [any]) => {
  const caustic = texture(causticTile.texture, lightCoord.xy.mul(waterParams.causticScale)).rgb;
  // Keep a diffuse floor so the light does not become a pure web pattern.
  const lit = caustic.mul(2.4).add(0.45);
  return mix(vec3(1), lit, waterParams.causticStrength);
});

/**
 * Specular-only overlay for thin dielectric sheets (glass panes, water surface):
 * rgb adds reflection, alpha slightly darkens what is behind. Avoids transmission
 * passes so every layer stays visible through every other layer.
 */
export function createReflectiveOverlayMaterial(opts: { roughness: number; darken: number }) {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: 0x000000,
    roughness: opts.roughness,
    metalness: 0,
    transparent: true,
    opacity: opts.darken,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.fog = false;
  keepBackgroundBuffers(m);
  return m;
}

/**
 * Clear layers and specks must not replace the normal and velocity of what is behind them, which ambient occlusion
 * and temporal anti-aliasing read. With zero alpha these attachments stay untouched (see createPipeline).
 */
export function keepBackgroundBuffers(m: THREE.NodeMaterial) {
  m.mrtNode = mrt({ normal: vec4(0), velocity: vec4(0) });
}

/**
 * Underside of the surface. Beyond the critical angle water is a perfect mirror, so from the side the tank interior
 * is seen upside down in it. The mirrored ray is followed to the walls of the tank and looked up on screen.
 */
export function createSurfaceMirrorMaterial() {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.BackSide });
  m.fog = false;
  keepBackgroundBuffers(m);
  const slope = surfaceSlope(positionWorld.xz);
  const d = normalize(positionWorld.sub(cameraPosition));
  const r = reflect(d, normalize(vec3(slope.x, -1, slope.y))).add(vec3(1e-5)).toVar();
  const far = max(vec3(...WATER_BOX.min).sub(positionWorld).div(r), vec3(...WATER_BOX.max).sub(positionWorld).div(r));
  const hit = positionWorld.add(r.mul(min(far.x, min(far.z, max(far.y, 0.02)))));
  const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(hit, 1)));
  const ndc = clip.xy.div(clip.w);
  const at = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
  const edge = max(abs(ndc.x), abs(ndc.y));
  const image = viewportSharedTexture(at.clamp(0.002, 0.998)).rgb.mul(0.92);
  // Under water a plain bright surface is calmer than a second, broken-up picture of the plants.
  m.colorNode = mix(vec3(0.3, 0.42, 0.35), image, smoothstep(1.25, 0.9, edge).mul(view.outside));
  // sin(48.6 deg) = 0.75: steeper views look out of the water through Snell's window.
  m.opacityNode = smoothstep(0.62, 0.77, length(d.xz)).mul(0.94);
  return m;
}

export function createWaterSurfaceMaterial() {
  const m = createReflectiveOverlayMaterial({ roughness: 0.02, darken: 0.06 });
  m.ior = 1.333;
  return m;
}

export function createGlassMaterial() {
  const m = createReflectiveOverlayMaterial({ roughness: 0.015, darken: 0.035 });
  m.ior = 1.52;
  // Keep the reflections of the bright room from washing out the view into the water, and off close-ups altogether.
  m.specularIntensityNode = view.outside.mul(0.3);
  m.opacityNode = view.outside.mul(0.035);
  return m;
}

/** Glass edges seen end-on read as bright green lines — a strong realism cue. */
export function createGlassEdgeMaterial() {
  return new THREE.MeshPhysicalNodeMaterial({
    color: 0x4f8f6a,
    roughness: 0.05,
    transparent: true,
    opacity: 0.55,
    metalness: 0,
  });
}
