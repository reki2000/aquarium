import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, abs, dot, exp, float, getScreenPosition, getViewPosition, interleavedGradientNoise, length,
  lightShadowMatrix, max, min, mix, normalize, refract, rtt, screenCoordinate, screenSize, sign, sin, smoothstep, step, texture, time,
  uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { WATER_BOX, type QualitySettings } from '../config';
import { PORT_FADE, lightShaft, surfaceSlope, waterParams } from '../materials/water';

/** Conversions between screen and world for full-screen passes, where the built-in camera nodes refer to the quad. */
function cameraSpace(camera: THREE.PerspectiveCamera) {
  const world = uniform(camera.matrixWorld);
  const view = uniform(camera.matrixWorldInverse);
  const projection = uniform(camera.projectionMatrix);
  const unprojection = uniform(camera.projectionMatrixInverse);
  return {
    origin: world.mul(vec4(0, 0, 0, 1)).xyz,
    toWorld: (at: any, depth: any) => world.mul(vec4(getViewPosition(at, depth, unprojection), 1)).xyz,
    toScreen: (p: any) => getScreenPosition(view.mul(vec4(p, 1)).xyz, projection),
    distanceAhead: (p: any) => view.mul(vec4(p, 1)).z.negate(),
  };
}

/** Distances at which a ray enters and leaves the water, per axis. */
function waterSpan(origin: any, dir: any) {
  const d = dir.add(vec3(1e-6));
  const t0 = vec3(...WATER_BOX.min).sub(origin).div(d);
  const t1 = vec3(...WATER_BOX.max).sub(origin).div(d);
  return { near: min(t0, t1), far: max(t0, t1) };
}

/**
 * Light shafts: single scattering of the lamp by suspended matter, marched along the view ray through the water.
 * Uses the lamp's shadow map, so plants, wood and rocks cut dark lanes into the beams. Returns a low-resolution texture.
 */
export function lightShafts(depth: any, camera: THREE.PerspectiveCamera, lamp: THREE.SpotLight, q: QualitySettings) {
  const space = cameraSpace(camera);
  // The lamp's real shadow map only exists once the scene has been rendered; until then nothing is in shadow.
  const blank = new THREE.DepthTexture(1, 1);
  blank.compareFunction = THREE.LessEqualCompare;
  const shadowMap = texture(blank);
  const shadowReady = uniform(0).onRenderUpdate(() => {
    const map = lamp.shadow.map?.depthTexture;
    if (map) shadowMap.value = map;
    return map ? 1 : 0;
  });
  const toShadow = lightShadowMatrix(lamp);

  const march = Fn(() => {
    const origin = space.origin.toVar();
    const ray = space.toWorld(uv(), depth.sample(uv()).r).sub(origin).toVar();
    const len = length(ray);
    const dir = ray.div(len).toVar();
    const { near, far } = waterSpan(origin, dir);
    const enter = max(max(near.x, max(near.y, near.z)), 0).toVar();
    const span = min(min(far.x, min(far.y, far.z)), len).sub(enter).toVar();
    const glow = float(0).toVar();
    If(span.greaterThan(0), () => {
      const stride = span.div(q.shaftSteps);
      const jitter = interleavedGradientNoise(screenCoordinate.xy);
      Loop(q.shaftSteps, ({ i }: any) => {
        const t = enter.add(stride.mul(float(i).add(jitter)));
        const p = origin.add(dir.mul(t)).toVar();
        const s = toShadow.mul(vec4(p, 1)).toVar();
        const c = s.xyz.div(s.w);
        const lit = mix(float(1), (shadowMap.sample(vec2(c.x, c.y.oneMinus())) as any).compare(c.z).r, shadowReady);
        const depthBelow = float(WATER_BOX.max[1]).sub(p.y);
        // The beams weaken with depth and towards the edge of the lamp's cone.
        const cone = float(1).sub(smoothstep(0.55, 1, length(c.xy.sub(0.5)).mul(2)));
        glow.addAssign(lightShaft(p).add(0.1).mul(lit).mul(cone).mul(exp(depthBelow.mul(-3.2))).mul(exp(t.sub(enter).mul(-1.5))));
      });
      glow.mulAssign(stride);
    });
    // Compressed, so that looking up into the lamp does not wash out the picture.
    const beam = glow.mul(6.5);
    return vec4(vec3(0.84, 1, 0.9).mul(beam.div(beam.mul(1.1).add(1))).mul(waterParams.shaftStrength), 1);
  });
  const rays: any = rtt(march(), null, null, { resolutionScale: q.shaftScale, depthBuffer: false });
  // A 3x3 box filter removes the per-pixel jitter of the ray starts.
  const texel = vec2(1).div(screenSize.mul(q.shaftScale));
  let sum: any = vec3(0);
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) sum = sum.add(rays.sample(uv().add(texel.mul(vec2(x, y)))).rgb);
  return sum.div(9);
}

/**
 * Refraction at the glass and the water surface. Each view ray is bent by Snell's law where it enters the water and then
 * matched with the depth of the scene, which brings the interior closer and slightly separates the colors towards the sides.
 * `frame` holds the parts of the tank in front of the water (see TankFrame), which stay as they are.
 * Returns a texture with the refracted color and, in alpha, the distance ahead of the camera for the depth of field.
 */
export function refraction(color: any, depth: any, frame: any, camera: THREE.PerspectiveCamera) {
  const space = cameraSpace(camera);
  // The bending follows a coarse, smoothed distance map: thin antennae and legs move with their surroundings
  // instead of breaking up where the depth jumps.
  const distanceMap: any = rtt(Fn(() => {
    const origin = space.origin.toVar();
    const texel = vec2(8).div(screenSize);
    const sum = float(0).toVar();
    for (const x of [-1.5, -0.5, 0.5, 1.5]) for (const y of [-1.5, -0.5, 0.5, 1.5]) {
      const at = uv().add(texel.mul(vec2(x, y)).mul(0.8)).clamp(0.001, 0.999);
      const ray = space.toWorld(at, depth.sample(at).r).sub(origin).toVar();
      const len = length(ray);
      const { far } = waterSpan(origin, ray.div(len));
      sum.addAssign(min(len, max(min(far.x, min(far.y, far.z)), 0.01)));
    }
    return vec4(sum.div(16), 0, 0, 1);
  })(), null, null, { resolutionScale: 1 / 8, depthBuffer: false });

  // Near the pane, rays can bend out of the picture. Mirroring it there avoids streaks of repeated border pixels.
  const mirror = (at: any) => float(1).sub(abs(float(1).sub(abs(at)))).clamp(0.001, 0.999);

  const pass = Fn(() => {
    const origin = space.origin.toVar();
    const at = uv().toVar();
    const seen = space.toWorld(at, depth.sample(at).r).toVar();
    const straight = seen.sub(origin).toVar();
    const len = length(straight).toVar();
    const dir = straight.div(len).toVar();
    const { near, far } = waterSpan(origin, dir);
    const enter = max(near.x, max(near.y, near.z)).toVar();
    const leave = min(far.x, min(far.y, far.z));
    const red = at.toVar();
    const blue = at.toVar();

    If(leave.greaterThan(max(enter, 0)).and(len.greaterThan(enter)), () => {
      const outside = step(0, enter).toVar();
      const start = max(enter, 0).toVar();
      const entry = origin.add(dir.mul(start)).toVar();
      // The face that is crossed last is the one the ray enters through; only the top one has waves.
      const face = step(vec3(enter), near).toVar();
      const slope = surfaceSlope(entry.xz).mul(face.y);
      const normal = normalize(sign(dir).negate().mul(face).add(vec3(slope.x, 0, slope.y))).toVar();
      const gap = abs(dot(entry.sub(origin), normal));
      const bend = waterParams.refraction.mul(smoothstep(0, PORT_FADE, gap)).mul(outside).toVar();
      const bent = (n: number) => mix(dir, refract(dir, normal, float(1).div(mix(float(1), float(n), bend))), outside);
      const inner = bent(1.333).toVar();

      // Currents of slightly uneven temperature make the picture waver, more so the more water is looked through.
      const a = entry.add(dir.mul(0.06)).toVar();
      const w = time.toVar();
      const waver = vec3(
        sin(a.y.mul(46).add(w.mul(1.1)).add(sin(a.x.mul(29).sub(w.mul(0.5))).mul(1.5))),
        sin(a.x.mul(38).sub(w.mul(0.9)).add(sin(a.y.mul(33).add(w.mul(0.7))).mul(1.5))).mul(0.6),
        sin(a.y.mul(41).sub(w.mul(0.8)).add(a.x.mul(17))),
      ).mul(0.002).mul(waterParams.shimmer).toVar();

      // Slide along the bent ray until it meets the scene.
      const s = distanceMap.sample(at).r.sub(start).toVar();
      const reach = waterSpan(entry, inner).far;
      const limit = min(reach.x, min(reach.y, reach.z)).toVar();
      Loop(4, () => {
        s.assign(s.clamp(0, limit));
        const p = entry.add(inner.add(waver).mul(s));
        at.assign(space.toScreen(p).clamp(0.001, 0.999));
        seen.assign(origin.add(normalize(space.toWorld(at, float(0.5)).sub(origin)).mul(distanceMap.sample(at).r)));
        s.assign(dot(seen.sub(entry), inner));
      });
      s.assign(s.clamp(0, limit));
      red.assign(mirror(space.toScreen(entry.add(bent(1.3315).add(waver).mul(s)))));
      at.assign(mirror(space.toScreen(entry.add(inner.add(waver).mul(s)))));
      blue.assign(mirror(space.toScreen(entry.add(bent(1.3355).add(waver).mul(s)))));
    });
    seen.assign(space.toWorld(at, depth.sample(at).r));
    const mid = color.sample(at);
    const bentColor = vec4(color.sample(red).r, mid.g, color.sample(blue).b, space.distanceAhead(seen));
    const part = frame.sample(uv()).toVar();
    const share = max(part.b, 1e-4);
    const tint = vec3(0.05, 0.16, 0.095).mul(max(part.r.div(share), 0)).add(0.006);
    return mix(bentColor, vec4(tint, part.g.div(share)), part.b);
  });
  return rtt(pass(), null, null, { depthBuffer: false });
}
