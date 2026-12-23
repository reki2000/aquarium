import * as THREE from 'three/webgpu';
import {
  convertToTexture, float, mix, mrt, normalView, output, packNormalToRGB, pass, sample, screenSize, uniform,
  unpackRGBToNormal, vec4, velocity,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import type { QualitySettings } from '../config';
import { lightShafts, refraction } from './underwater';

export const postParams = {
  focusDistance: uniform(0.62),
  /** World position in focus (the camera target). */
  focusPoint: uniform(new THREE.Vector3()),
  /** Distance from the focal plane at which the blur is complete. */
  focalLength: uniform(0.12),
  /** Blur radius in pixels on a 720-line screen. */
  bokehScale: uniform(6),
  /** User multiplier for all blur. */
  bokeh: uniform(1),
  aoStrength: uniform(0.6),
};

/** Follow the camera target. As with a real lens, the closer the subject, the shallower the focus and the larger the blur. */
export function updateFocus(camera: THREE.Camera, target: THREE.Vector3, auto: boolean) {
  postParams.focusPoint.value.copy(target);
  const d = auto ? camera.position.distanceTo(target) : postParams.focusDistance.value;
  if (auto) {
    postParams.focusDistance.value = d;
    postParams.focalLength.value = d * THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(d, 0.1, 1), 0.1, 1, 1, 0.45);
  }
  postParams.bokehScale.value = THREE.MathUtils.clamp(5.5 * Math.pow(1 / d, 0.45), 4, 14);
}

/**
 * Scene → GTAO → light shafts → bloom → TRAA → refraction → DOF.
 * Tone mapping + sRGB happen in the pipeline's output transform.
 */
export function createPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, lamp: THREE.SpotLight, frame: THREE.Scene, q: QualitySettings) {
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  const buffers = mrt({ output, normal: vec4(packNormalToRGB(normalView) as any, 1), velocity: vec4(velocity as any, 0, 1) });
  // Alpha-blended, so that clear layers can leave these two untouched (see keepBackgroundBuffers).
  for (const name of ['normal', 'velocity']) buffers.setBlendMode(name, new THREE.BlendMode(THREE.NormalBlending));
  scenePass.setMRT(buffers);
  // 8-bit is plenty for packed normals and halves that attachment's bandwidth.
  scenePass.getTexture('normal').type = THREE.UnsignedByteType;

  const color = scenePass.getTextureNode('output');
  const depth = scenePass.getTextureNode('depth');
  const packedNormal = scenePass.getTextureNode('normal');
  const normal = sample((uv: any) => unpackRGBToNormal(packedNormal.sample(uv)));
  const vel = scenePass.getTextureNode('velocity');

  let lit: any = color;
  if (q.ao) {
    const aoPass = ao(depth, normal, camera);
    aoPass.resolutionScale = 0.5;
    lit = color.mul(mix(float(1), aoPass.getTextureNode().r, postParams.aoStrength));
  }
  lit = lit.add(lightShafts(depth, camera, lamp, q));
  if (q.bloom) lit = lit.add(bloom(lit, 0.18, 0.35, 0.85));

  // Refraction comes after the temporal pass: the motion vectors describe the scene before it is bent.
  const still = convertToTexture(traa(lit, depth, vel, camera));
  const seen: any = refraction(still, depth, pass(frame, camera, { samples: 4 }).getTextureNode(), camera);
  let out: any = vec4(seen.rgb, 1);
  if (q.dof) {
    const radius = postParams.bokehScale.mul(postParams.bokeh).mul(screenSize.y.div(720));
    out = dof(seen, seen.a.negate(), postParams.focusDistance, postParams.focalLength, radius);
  }

  pipeline.outputNode = out;
  return pipeline;
}
