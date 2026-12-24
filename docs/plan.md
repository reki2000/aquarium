# Implementation plan

## Decisions (2026-09-26)

| Item | Decision |
|---|---|
| Main subject | Cherry (*Neocaridina davidi*), Amano (*Caridina multidentata*) and crystal red bee shrimp (*Caridina cantonensis*) |
| Target | Desktop first: WebGPU with a WebGL2 fallback. Mobile support at the low quality tier is optional. |
| Purpose | Aquarium viewing with orbit and macro follow cameras |
| Shrimp model | A user-supplied GLB can replace the procedural cherry shrimp using [the model specification](shrimp-model-spec.md). |

## Technology

- three.js r186 `WebGPURenderer` and TSL; Vite aliases `three` to the WebGPU build.
- Vite, TypeScript and lil-gui.
- Procedural textures and geometry for the aquarium. The shrimp uses a texture derived from a public-domain reference photograph. Replaceable assets live in `public/assets/`.

## Rendering techniques

| Element | Technique | Location |
|---|---|---|
| Water color and turbidity | Beer–Lambert attenuation and scattering based on the camera ray's distance through the water box (`scene.fogNode`) | `src/materials/water.ts` |
| Caustics | Procedural TSL caustics on the top SpotLight's `colorNode`, with small RGB offsets for dispersion and shadows | `src/materials/water.ts`, `src/scene/lighting.ts` |
| Glass and water surface | Reflection overlays with additive light and slight attenuation, without transmission passes; green glass edges | `src/materials/water.ts`, `src/scene/tank.ts` |
| Soil, gravel, rocks and driftwood | Instanced soil pellets and gravel, procedural TSL materials and geometry | `src/materials/hardscape.ts`, `src/scene/hardscape.ts` |
| Plants | Instanced leaves with translucent lighting and shader sway | `src/scene/plants.ts` |
| Suspended matter | Instanced sprites (dust, flakes, bubbles) drifting with TSL, defocused per sprite | `src/entities/particles.ts` |
| Light shafts and refraction | Screen-space passes: shadowed ray march; Snell's law matched with a smoothed distance map. Applied only to distant views through a single pane. The shimmer is exaggerated for effect | `src/post/underwater.ts` |
| Shrimp | Per-species proportions and behavior (`species.ts`), procedural anatomy skinned to one skeleton (`anatomy.ts`), per-species SSS / transmission materials, planted-foot gait and a behavior state machine | `src/entities/shrimp/` |
| Post-processing | GTAO → light shafts → Bloom → TRAA → refraction → DOF, selected by quality tier | `src/post/pipeline.ts` |

## Phases

| # | Work | Status |
|---|---|---|
| 0 | Foundation: Vite, TypeScript, three.js WebGPU, GUI, quality tiers and screenshot verification | Complete |
| 1 | Tank and lighting: glass, underwater attenuation, water surface, caustics and post-processing | First version complete |
| 2 | Layout: soil, rocks and driftwood | First procedural version complete |
| 3 | Plants: Vallisneria, Rotala, Cryptocoryne, Anubias, hairgrass and willow moss with swaying shaders | First version complete |
| 4 | Shrimp appearance | Three species complete; optional GLB replacement for the cherry shrimp |
| 5 | Rig and animation: foot contact and walking on rocks | Complete; walking along driftwood remains pending |
| 6 | Behavior: food maps, molts and colony density | Basic state machine implemented |
| 7 | Finishing: bubbles, light shafts, underwater total internal reflection and an HDRI room | Pending |
| 8 | Optimization: LOD and path-traced still images | Pending |

## Known issues

- Each procedural shrimp draws 4–6 skinned meshes sharing one skeleton. There is no distance LOD yet.
- Headless Chromium with SwiftShader may omit WebGPU canvases from screenshots, so automated checks use `backend=webgl`.
- Shrimp climb stones but not driftwood, which acts as an obstacle.

## Visual references (2026-12-23)

Looked at for proportions, coloring and posture only; no footage or frames are included in this repository. Only the published still frames were accessible, not the playing videos, so gait and claw timing were set by judgment rather than measured.

- Amano: [The Intricate World of Amano Shrimp](https://www.youtube.com/watch?v=0UpYljXFmpQ), [feeding behaviour](https://www.youtube.com/watch?v=x6OEbbIdz94), [grazing](https://www.youtube.com/watch?v=m6kSWt4dQqU)
- Bee: [crystal red shrimp eating](https://www.youtube.com/watch?v=xudMtwCTqk4), [slow motion eating and swimming](https://www.youtube.com/watch?v=XBEwcaz0uPg), [close-up 4K](https://www.youtube.com/watch?v=DvNWFWku04Y)
- Cherry: [macro video](https://www.youtube.com/watch?v=NR5DcvHiT58), [The Secret World of Red Cherry Shrimps](https://www.youtube.com/watch?v=bX7QuQWVEs8)
- Legs: read by hand off the reference photo (`assets-src/shrimp/`, one egg-carrying *Neocaridina*, side view). Pairs 3-5 leave the shell at 0.83, 0.90 and 0.98 of the carapace length (model 0.81, 0.91, 0.98). On pair 3, shell edge to main knee is about 17.5% of body length and the merus about 1.3% thick. Below the knee the leg is foreshortened and partly hidden, so those lengths, the other legs and the claws are set by eye. The propodus-to-dactylus ratio of about 3 follows [this *Neocaridina* table](https://bmcgenet.biomedcentral.com/articles/10.1186/s12863-019-0788-y/tables/4). Both *Caridina* species reuse these proportions; no measurements were found for them.
- Trunk depth: 20% slimmer than the photo profile, set by eye.
- Swimmeret beat (about 6 Hz in fast swimming): [Metachronal swimming](https://en.wikipedia.org/wiki/Metachronal_swimming). Tail-flip speeds (mean 0.4–1.1 m/s in *Crangon crangon*): [Arnott et al. 1998](https://pure.uhi.ac.uk/en/publications/tail-flip-mechanism-and-size-dependent-kinematics-of-escape-swimm/).
