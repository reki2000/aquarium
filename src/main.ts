import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'lil-gui';
import { Music } from './audio/music';
import { QUALITY, TANK, type QualityTier } from './config';
import { apparentPosition, createCaustics, underwaterFog, updateView, waterParams } from './materials/water';
import { Terrain } from './sim/terrain';
import { createTank } from './scene/tank';
import { TankFrame } from './scene/frame';
import { createHardscape } from './scene/hardscape';
import { createPlants } from './scene/plants';
import { setupLighting } from './scene/lighting';
import { Cinema } from './scene/cinema';
import { updateDetail } from './scene/detail';
import { gpuOptions, setupGpuMenu } from './util/gpu';
import { FramePacer } from './util/pacing';
import { ShrimpColony } from './entities/shrimp/ShrimpColony';
import { SPECIES, SPECIES_IDS, type SpeciesId } from './entities/shrimp/species';
import { shrimpLook } from './entities/shrimp/shrimpMaterials';
import { createSuspendedMatter } from './entities/particles';
import { createPipeline, postParams, updateFocus } from './post/pipeline';

const params = new URLSearchParams(location.search);
const tier = (params.get('quality') as QualityTier) ?? 'high';
const quality = QUALITY[tier] ?? QUALITY.high;
const status = document.getElementById('status')!;
const frozen = params.has('freeze');
const loading = document.getElementById('loading')!;
const loadingMessage = document.getElementById('loading-message')!;
const loadingRetry = document.getElementById('loading-retry')!;
loadingRetry.addEventListener('click', () => location.reload());

// Give the browser a paint between expensive startup steps so their labels are visible.
const paintLoading = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
});
async function loadingStage(message: string) {
  loadingMessage.textContent = message;
  await paintLoading();
}

/** ?cherry= / ?amano= / ?bee= set one species; ?shrimp= shares a total between all three. */
function speciesCounts() {
  const read = (key: string) => {
    const n = Number(params.get(key) ?? NaN);
    return Number.isFinite(n) ? Math.min(60, Math.max(0, Math.round(n))) : undefined;
  };
  const total = read('shrimp');
  const counts = {} as Record<SpeciesId, number>;
  SPECIES_IDS.forEach((id, i) => {
    const share = total === undefined ? Math.round(SPECIES[id].defaultCount * quality.shrimp) : Math.floor((total + SPECIES_IDS.length - 1 - i) / SPECIES_IDS.length);
    counts[id] = read(id) ?? share;
  });
  return counts;
}

async function main() {
  await loadingStage('Preparing the renderer…');
  const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: params.get('backend') === 'webgl', ...(await gpuOptions(params)) });
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.35;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  await loadingStage('Building the tank, substrate, rocks and driftwood…');
  const scene = new THREE.Scene();
  scene.fogNode = underwaterFog();

  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.004, 20);
  camera.position.set(0.05, 0.2, 1.1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.14, 0);
  controls.enableDamping = true;
  controls.minDistance = 0.06;
  controls.maxDistance = 2.2;
  controls.maxPolarAngle = Math.PI * 0.62;

  const terrain = new Terrain();
  scene.add(createTank());
  const frame = new TankFrame();
  scene.add(frame.group);
  const { group: hardscape, wood } = createHardscape(terrain, quality.granule);
  scene.add(hardscape);
  await loadingStage('Planting…');
  const { group: plants, sights } = createPlants(terrain, wood, quality.foliage);
  scene.add(plants);
  await loadingStage('Preparing the lighting…');
  const lighting = setupLighting(scene, renderer, quality);
  scene.add(createSuspendedMatter(quality.particles, terrain));

  await loadingStage('Preparing the shrimp models and textures…');
  const colony = new ShrimpColony(terrain);
  await colony.spawn(speciesCounts());
  scene.add(colony.group);

  await loadingStage('Preparing the water and visual effects…');
  // ?post=off renders the scene directly (debugging / very old GPUs).
  const pipeline = params.get('post') === 'off' ? null : createPipeline(renderer, scene, camera, lighting.top, frame.overlay, quality);

  // --- Camera modes -----------------------------------------------------------
  type Mode = 'cinema' | 'orbit' | 'follow';
  const view = { mode: 'orbit' as Mode, follow: 0, autoFocus: true };
  const cinema = new Cinema(terrain, colony, sights, document.getElementById('curtain')!);
  const cinemaButton = document.getElementById('cinema') as HTMLButtonElement;
  const followOffset = new THREE.Vector3();
  const setMode = (mode: Mode) => {
    view.mode = mode;
    if (mode === 'cinema') cinema.start();
    else cinema.stop();
    cinemaButton.textContent = mode === 'cinema' ? '▶ Cinema on' : '▷ Cinema off';
    cinemaButton.setAttribute('aria-pressed', String(mode === 'cinema'));
    if (mode === 'follow') {
      const s = colony.shrimp[view.follow % colony.shrimp.length];
      if (!s) return;
      controls.target.copy(s.object.position);
      const k = SPECIES[s.species].length / 0.026;
      camera.position.copy(s.object.position).add(new THREE.Vector3(0.012, 0.028, 0.085).multiplyScalar(k));
    }
  };

  // ?camera=orbit starts with the manual camera; so do inspection (?freeze) and a preference for less motion.
  const still = frozen || matchMedia('(prefers-reduced-motion: reduce)').matches;
  setMode((params.get('camera') ?? (still ? 'orbit' : 'cinema')) === 'cinema' ? 'cinema' : 'orbit');
  cinemaButton.addEventListener('click', () => setMode(view.mode === 'cinema' ? 'orbit' : 'cinema'));

  /** Follow the next individual of a species. */
  const watch = (id: SpeciesId) => {
    const n = colony.shrimp.length;
    for (let k = 1; k <= n; k++) {
      const i = (view.follow + k) % n;
      if (colony.shrimp[i].species !== id) continue;
      view.follow = i;
      setMode('follow');
      return;
    }
  };

  // --- Debug GUI ---------------------------------------------------------------
  const gui = new GUI({ title: 'Aqualium' });
  const camF = gui.addFolder('Camera');
  camF.add(view, 'mode', ['cinema', 'orbit', 'follow']).listen().onChange(setMode);
  camF.add(view, 'autoFocus');
  camF.add(postParams.focusDistance, 'value', 0.02, 2).name('focus (m)').listen();
  camF.add(postParams.focalLength, 'value', 0.01, 1).name('focal range').listen();
  camF.add(postParams.bokeh, 'value', 0, 3).name('bokeh');
  const waterF = gui.addFolder('Water');
  waterF.add(waterParams.scatterDensity, 'value', 0, 8).name('turbidity');
  waterF.add(waterParams.absorption.value, 'x', 0, 6).name('absorb R');
  waterF.add(waterParams.absorption.value, 'y', 0, 3).name('absorb G');
  waterF.add(waterParams.absorption.value, 'z', 0, 3).name('absorb B');
  waterF.add(waterParams.causticStrength, 'value', 0, 1.5).name('caustics');
  waterF.add(waterParams.causticScale, 'value', 0.5, 8).name('caustic scale');
  waterF.add(waterParams.causticSpeed, 'value', 0, 2).name('caustic speed');
  waterF.add(waterParams.shaftStrength, 'value', 0, 3).name('light shafts');
  waterF.add(waterParams.refraction, 'value', 0, 1).name('refraction');
  waterF.add(waterParams.shimmer, 'value', 0, 4).name('shimmer');
  waterF.add(waterParams.particles, 'value', 0, 3).name('particles');
  const shrimpF = gui.addFolder('Shrimp');
  for (const id of SPECIES_IDS) {
    const { label } = SPECIES[id];
    const counts = { [id]: colony.count(id) };
    shrimpF.add(counts, id, 0, 60, 1).name(label).onFinishChange((n: number) => {
      colony.setCount(id, n);
      view.follow = 0;
      if (view.mode === 'follow' && !colony.shrimp.length) view.mode = 'orbit';
    });
    shrimpF.add({ watch: () => watch(id) }, 'watch').name(`▶ follow ${SPECIES[id].scientific}`);
  }
  shrimpF.add(shrimpLook.clarity, 'value', 0, 1.3).name('clarity');
  shrimpF.add(shrimpLook.grain, 'value', 0, 3).name('surface grain');
  shrimpF.add(shrimpLook.pigment, 'value', 0, 2).name('pigment');
  const lightF = gui.addFolder('Light');
  lightF.add(lighting.top, 'intensity', 0, 30).name('top LED');
  lightF.add(lighting.room, 'intensity', 0, 2).name('room');
  lightF.add(renderer, 'toneMappingExposure', 0.2, 3).name('exposure');
  lightF.add(postParams.aoStrength, 'value', 0, 1).name('AO');
  const music = new Music(document.getElementById('music') as HTMLButtonElement);
  gui.addFolder('Sound').add(music, 'volume', 0, 1).name('music volume');
  // The panel would cover part of the picture.
  if (view.mode === 'cinema') gui.close();
  else gui.open();

  const onResize = () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  };
  addEventListener('resize', onResize);

  // Tap a shrimp: it escapes with a tail flip. Drags (orbiting) are ignored.
  const down = new THREE.Vector2();
  const ndc = new THREE.Vector3();
  const seen = new THREE.Vector3();
  renderer.domElement.addEventListener('pointerdown', (e) => down.set(e.clientX, e.clientY));
  // Dragging or zooming takes over from the cinema camera, right where it is.
  const takeOver = () => {
    if (view.mode === 'cinema') setMode('orbit');
  };
  renderer.domElement.addEventListener('wheel', takeOver, { passive: true });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.buttons && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) takeOver();
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (down.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 5) return;
    let best = 0.04;
    let hit: (typeof colony.shrimp)[number] | null = null;
    for (const s of colony.shrimp) {
      seen.copy(s.object.position).setY(s.object.position.y + s.brain.length * 0.2);
      apparentPosition(seen, camera.position, ndc).project(camera);
      if (ndc.z > 1) continue;
      const d = Math.hypot(((ndc.x + 1) / 2 - e.clientX / innerWidth) * camera.aspect, (1 - ndc.y) / 2 - e.clientY / innerHeight);
      const reach = Math.max(0.025, (s.brain.length * 0.6) / camera.position.distanceTo(s.object.position));
      if (d < reach && d / reach < best / 0.04) {
        best = (d / reach) * 0.04;
        hit = s;
      }
    }
    if (hit) colony.startle(hit.object.position, 0.03);
  });

  // --- Loop ---------------------------------------------------------------------------
  const clock = new THREE.Timer();
  let frames = 0;
  let fpsTime = 0;
  const debug = { frames: 0, ready: false };
  (window as unknown as { __aqualium: unknown }).__aqualium = { debug, music, renderer, scene, waterParams, postParams, colony, terrain, camera, controls, cinema, setMode, watch, view };

  const renderCaustics = createCaustics(renderer, quality.causticSize);
  // ?adaptive=off keeps the full resolution however slow the device is (screenshots, measurements).
  const pacer = new FramePacer(params.get('adaptive') === 'off' ? null : (scale) => {
    renderer.setPixelRatio(quality.pixelRatio * scale);
  });
  const refresh = (all: boolean) => {
    camera.updateMatrixWorld();
    updateView(camera.position);
    if (pipeline) frame.update(camera.position);
    updateDetail(camera, innerHeight * renderer.getPixelRatio());
    if (all || pacer.due('shadow')) lighting.top.shadow.needsUpdate = true;
    if (all || pacer.due('caustics')) renderCaustics();
  };

  await loadingStage('Rendering the first frame…');
  colony.update(0);
  if (view.mode === 'cinema') cinema.update(0, camera, controls.target);
  else controls.update(0);
  updateFocus(camera, controls.target, view.autoFocus);
  refresh(true);
  if (pipeline) pipeline.render();
  else renderer.render(scene, camera);
  await paintLoading();
  loading.hidden = true;
  void setupGpuMenu(renderer, params).catch((e) => console.warn('[gpu] could not list the graphics hardware', e));

  renderer.setAnimationLoop((timestamp) => {
    if (!pacer.begin(timestamp)) return;
    clock.update(timestamp);
    const elapsed = clock.getDelta();
    const dt = Math.min(elapsed, 1 / 20);
    // ?freeze keeps the shrimp still (inspection / screenshots) while rendering continues.
    colony.update(frozen ? 0 : dt, camera.position);

    if (view.mode === 'follow') {
      const s = colony.shrimp[view.follow % colony.shrimp.length];
      if (s) {
        followOffset.copy(camera.position).sub(controls.target);
        controls.target.lerp(s.object.position, Math.min(1, dt * 3));
        camera.position.copy(controls.target).add(followOffset);
      }
    }
    if (view.mode === 'cinema') cinema.update(Math.min(elapsed, 0.25), camera, controls.target);
    else controls.update(dt);
    updateFocus(camera, controls.target, view.autoFocus);

    refresh(false);
    if (pipeline) pipeline.render();
    else renderer.render(scene, camera);

    frames++;
    debug.frames++;
    fpsTime += elapsed;
    if (fpsTime > 0.5) {
      status.textContent = `${backend} · ${tier} · ${(frames / fpsTime).toFixed(0)} fps · ${SPECIES_IDS.map((id) => `${SPECIES[id].label} ${colony.count(id)}`).join(', ')} (${colony.source}) · tank ${TANK.width * 100}cm`;
      frames = 0;
      fpsTime = 0;
      debug.ready = true;
    }
  });
}

main().catch((e) => {
  console.error(e);
  const message = e instanceof Error ? e.message : String(e);
  loading.hidden = false;
  loading.setAttribute('role', 'alert');
  document.getElementById('loading-title')!.textContent = 'Unable to start the aquarium';
  loadingMessage.textContent = message;
  document.getElementById('loading-spinner')!.hidden = true;
  document.getElementById('loading-hint')!.hidden = true;
  loadingRetry.hidden = false;
  status.textContent = `Failed to start: ${message}`;
});
