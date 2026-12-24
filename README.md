# Aquarium

A photorealistic freshwater shrimp aquarium that runs in the browser, built with three.js `WebGPURenderer` and TSL. Falls back to WebGL2 when WebGPU is unavailable.

> **Live demo:** <https://reki2000.github.io/aquarium/>
>
> Open the link in a recent Chrome or Edge to see the aquarium running in your browser. Use the GUI in the top-right corner to change the camera, water and lighting, or add URL parameters such as `?quality=medium` on slower machines (see [URL parameters](#url-parameters)).

![Overview of the tank](docs/images/overview.png)

## Species

Three freshwater species, each with its own proportions, shell optics, pigmentation and temperament:

| | Species | Look | Behavior |
|---|---|---|---|
| Red cherry | *Neocaridina davidi* | 26 mm, dense red chromatophores with pale flecks, slightly translucent | Unhurried grazing, short hops |
| Amano (Yamato) | *Caridina multidentata* | 44 mm, slim and glassy, rows of red-brown dashes, organs visible inside | Restless, fast walker, strong swimmer |
| Crystal red (bee) | *Caridina cantonensis* | 24 mm, stocky, opaque white with red saddles that differ per individual | Slow, methodical grazer, seldom swims |

Females are larger and more intensely colored, and some carry eggs. Click a shrimp to trigger its tail-flip escape.

![The three species](docs/images/species.png)

## Features

- **Water optics** — Beer–Lambert absorption and scattering along the view ray through the water volume, procedural caustics projected from the top light (with slight RGB dispersion), and Snell refraction at the glass. Refraction fades out in the water, close to the glass and where several panes are in view, so close-ups stay free of doubled pictures.
- **Light shafts** — beams scattered by the water, ray-marched against the lamp's shadow map so plants, wood and rocks cut into them.
- **Suspended matter** — drifting dust and flakes that light up inside the beams, plus rising oxygen bubbles. Specks off the focal plane widen into lens bokeh.
- **Planted aquascape** — five plant species (Vallisneria, Rotala, Cryptocoryne, Anubias on the wood, and a hairgrass lawn), cushions of willow moss, branching driftwood, stones, and a path of mixed river gravel through individually instanced soil pellets, all procedural.
- **Cinema mode** — the app opens with a slow camera that drifts through eleven scenes: the tank, the gravel path, plants and stones up close, and shrimp of each species. Drag or zoom to take over; the button at the bottom left switches it on and off.
- **Shrimp anatomy** — overlapping abdominal plates, legs jointed from coxa to dactylus, toothed rostrum, stalked eyes, antennal scales, brushed claws, swimmerets, tail fan and egg clutches, skinned to one skeleton per individual.
- **Shrimp motion** — feet stay planted until the body has moved on, claws pick at irregular intervals and carry food to the mouth, the abdomen arches, stretches and follows turns, two-jointed swimmerets beat in a metachronal wave, and antennae trail in the current. Shrimp walk in bursts, groom, climb stones, swim and escape backwards.
- **Background music** — an endless ambient piece with pads, bell notes, murmuring water and bubbles, synthesized in the browser with Web Audio. It starts with the first click or key press; the button at the bottom left switches it off, and the choice is remembered.
- **Post-processing** — GTAO, light shafts, bloom, TRAA, refraction and depth of field, switched by quality tier.
- **Replaceable model** — drop a glTF at `public/assets/shrimp/cherry.glb` to replace the procedural cherry shrimp.

## Rendering techniques

The scene uses three.js `WebGPURenderer` for real-time rendering through WebGPU, with WebGL2 as a fallback. Materials are built with **TSL (Three.js Shading Language)**: shader nodes describe how light, surface color and procedural noise interact on the GPU.

- **Water and glass:** Beer–Lambert absorption makes light fade and change color according to how far it travels through the water. Scattered light adds a subtle underwater tint, while reflective overlays provide glass and water-surface highlights. Animated slopes bend the view through the surface into small ripples.
- **Rocks, soil and wood:** soil is made of thousands of instanced pellets; noise functions generate their grit, mineral veins and wood grain. Physically based materials use roughness and surface normals to control how these surfaces catch the light.
- **Shrimp:** each species has its own shell material. The cherry shrimp blends a photo-derived texture with procedural pigment, the Amano shrimp is almost entirely transmissive, with opaque organs visible inside, and the bee shrimp is mostly opaque with clear shell margins. Patterns live in rest-pose space and vary per individual.
- **Finishing effects:** GTAO adds contact shading, bloom softens bright highlights, and TRAA blends information across frames to reduce jagged edges. Depth of field adds camera-focus blur at the high and medium quality tiers, and grows stronger as the camera moves closer. Neutral tone mapping converts the lighting into display colors.

To save work, soil pellets and shrimp switch to coarser meshes when small on screen, shadows and the shared caustic pattern refresh about 30 times per second, and drawing is capped at roughly 60 fps. The quality tiers adjust shadows, particle counts and optional effects to balance detail with rendering cost. See [the rendering pipeline](src/post/pipeline.ts) and [materials](src/materials/) for the implementation.

## Getting started

Requires Node.js 20.19+ (or 22.12+) and a browser with WebGPU (recent Chrome / Edge) or WebGL2.

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # type-check + production build into docs/
```

## GitHub Pages

Run `npm run build` and commit the generated files in `docs/` along with your changes, then push to `main`.

In the repository's **Settings → Pages**, select **Deploy from a branch**, branch **main**, and folder **/docs**. GitHub Pages publishes `docs/` directly whenever `main` is updated.

Build assets use relative URLs so they work under the repository's GitHub Pages path. Existing specifications and images in `docs/` are preserved during builds.

## URL parameters

| Parameter | Values | Description |
|---|---|---|
| `quality` | `high` (default) / `medium` / `low` | Shadow resolution, AO, DOF, bloom, light shaft samples, particle count |
| `adaptive` | `off` | Keep the full resolution. By default it is lowered in steps while the frame rate stays below about 40 fps |
| `camera` | `cinema` (default) / `orbit` | Start with the cinema camera or the manual one. `freeze` and a system preference for reduced motion also start with the manual one |
| `backend` | `webgl` | Force the WebGL2 backend |
| `gpu` | `high-performance` / `low-power` / `software` | Ask the browser for this kind of GPU. Set by the menu in the bottom-right corner |
| `cherry`, `amano`, `bee` | number | Number of each species (defaults 20, 10, 16; fewer at low quality) |
| `shrimp` | number | Total number, shared equally between the species |
| `post` | `off` | Disable post-processing |

The GUI in the top-right corner controls the camera (orbit / follow a species), the number of each species, water turbidity and absorption, caustics, light shafts, refraction, shimmer, particles, translucency and surface grain of the shrimp, blur and lighting.

The bottom-right corner names the graphics hardware in use. Click it to switch to another GPU, a software renderer or WebGL2. Browsers do not let a page list all GPUs, so it shows those they hand out on request; Chrome on Windows always offers the same one, which is chosen in the Windows graphics settings.

## Custom shrimp model

Place a binary glTF at `public/assets/shrimp/cherry.glb` and it will be loaded automatically. See [docs/shrimp-model-spec.md](docs/shrimp-model-spec.md) for orientation, scale and joint naming requirements.

## Screenshot verification

```sh
npm run build && npx vite preview --port 5198 &
SHOT_QUERY="backend=webgl&quality=medium" CHROME_PATH=<chromium> npm run shot -- http://localhost:5198/ screenshots
```

## Project layout

| Path | Contents |
|---|---|
| `src/scene/` | Tank, lighting, hardscape and plants |
| `src/materials/` | Water and hardscape TSL materials |
| `src/entities/shrimp/` | Species definitions, anatomy, materials, rig, animation and behavior |
| `src/post/` | Post-processing pipeline |
| `tools/shrimp-profile/` | Extracts the body profile and side texture from the reference photo |
| `scripts/` | Screenshot verification |
| `docs/` | Production build, implementation plan and model spec |

## Credits

- Reference photo of *Neocaridina heteropoda* by Pedro Doria Meunier, [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Neocaridina_heteropoda_female.png), public domain. See [assets-src/shrimp/SOURCE.md](assets-src/shrimp/SOURCE.md).
- three.js and its addons — MIT, copyright © 2010–2026 three.js authors.
- lil-gui — MIT, copyright © 2019 George Michael Brower.
- meshoptimizer / MeshoptDecoder — MIT, copyright © 2016–2026 Arseny Kapoulkine.
- MaterialX noise included in three.js — Apache-2.0, Academy Software Foundation project.
- Vite modulepreload polyfill — MIT, copyright © 2019–present VoidZero Inc. and Vite contributors.

Full license texts are included in [public/THIRD-PARTY-LICENSES.txt](public/THIRD-PARTY-LICENSES.txt) and copied into the published `docs/` directory. The site's **Licenses & credits** link opens these notices.

**Unresolved permission:** the caustic pattern in `src/materials/water.ts` identifies joltz0r / Dave_Hoskins as its source, but the original license has not been verified. Attribution alone does not establish permission to redistribute that implementation under MIT. See [docs/license-review.md](docs/license-review.md).

## License

Project code is licensed under [MIT](LICENSE). Third-party components retain their own licenses; the published site includes [THIRD-PARTY-LICENSES.txt](public/THIRD-PARTY-LICENSES.txt). See [the license review](docs/license-review.md) for asset provenance and the unresolved caustic shader permission.
