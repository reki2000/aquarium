import type * as THREE from 'three/webgpu';

/** The few parts of the WebGPU API used here; TypeScript's DOM library does not include them. */
interface AdapterInfo { vendor?: string; architecture?: string; device?: string; description?: string; isFallbackAdapter?: boolean }
interface Adapter { info?: AdapterInfo; isFallbackAdapter?: boolean; features: Iterable<string>; requestDevice(options: object): Promise<unknown> }
interface Gpu { requestAdapter(options: object): Promise<Adapter | null> }

/** Values of ?gpu=. A page cannot list GPUs; it can only ask for one by these traits and see what the browser offers. */
const CHOICES = ['high-performance', 'low-power', 'software'] as const;
type Choice = (typeof CHOICES)[number];

interface Option { key: string; label: string; detail: string; go: (params: URLSearchParams) => void }

const request = async (choice?: Choice): Promise<Adapter | null> => {
  const gpu = (navigator as { gpu?: Gpu }).gpu;
  const wish = choice === 'software' ? { forceFallbackAdapter: true } : { powerPreference: choice };
  return (await gpu?.requestAdapter({ featureLevel: 'compatibility', ...wish }).catch(() => null)) ?? null;
};

/** Renderer options for the GPU asked for in the address. An unavailable one falls back to the browser's default. */
export async function gpuOptions(params: URLSearchParams): Promise<Record<string, unknown>> {
  const choice = CHOICES.find((c) => c === params.get('gpu'));
  if (!choice || params.get('backend') === 'webgl') return {};
  if (choice !== 'software') return { powerPreference: choice };
  const adapter = await request(choice);
  const device = await adapter?.requestDevice({ requiredFeatures: [...adapter.features] }).catch(() => undefined);
  return device ? { device } : {};
}

const NAMES: Record<string, string> = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple', arm: 'Arm', qualcomm: 'Qualcomm', 'img-tec': 'Imagination', google: 'Google', microsoft: 'Microsoft', mesa: 'Mesa' };

const isSoftware = (info: AdapterInfo) => !!info.isFallbackAdapter || /swiftshader|llvmpipe|warp|basic render/i.test(`${info.architecture} ${info.description}`);
const keyOf = (info: AdapterInfo) => [info.vendor, info.architecture, info.device, info.description].join('|');

/** Name of an adapter. Browsers usually reveal just the maker and the chip family. */
function nameOf(info: AdapterInfo) {
  const maker = NAMES[info.vendor ?? ''] ?? info.vendor ?? '';
  const name = info.description || [maker, info.architecture].filter(Boolean).join(' ') || 'Unknown GPU';
  return isSoftware(info) ? `${name} (software)` : name;
}

/** Name of the GPU behind a WebGL context, usually the full product name. */
function webglName(gl: WebGL2RenderingContext | null) {
  if (!gl) return '';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x2786) Direct3D11 vs_5_0 ps_5_0, D3D11)" and the like.
  const angle = /^ANGLE \([^,]*, (.*), [^,]*\)$/.exec(name)?.[1] ?? name;
  return angle.replace(/^ANGLE Metal Renderer: /, '').replace(/^Vulkan [\d.]+ \((.*)\)$/, '$1').replace(/ \(0x[\da-f]+\)/gi, '').replace(/ (Direct3D|OpenGL|vs_).*$/, '').trim();
}

function probeWebgl() {
  const gl = document.createElement('canvas').getContext('webgl2');
  const name = webglName(gl);
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return { ok: !!gl, name };
}

/** Shows the GPU in use on a small button, which opens a list of the others that the browser offers. */
export async function setupGpuMenu(renderer: THREE.WebGPURenderer, params: URLSearchParams) {
  const button = document.getElementById('gpu') as HTMLButtonElement;
  const menu = document.getElementById('gpu-menu')!;
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; device?: { adapterInfo?: AdapterInfo }; gl?: WebGL2RenderingContext };
  const onWebgpu = !!backend.isWebGPUBackend;

  // Ask in turn; several wishes often lead to the same GPU.
  const found = new Map<string, { info: AdapterInfo; choice: Choice }>();
  for (const choice of CHOICES) {
    const adapter = await request(choice);
    if (!adapter) continue;
    const info: AdapterInfo = adapter.info ?? {};
    const all = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: info.isFallbackAdapter ?? adapter.isFallbackAdapter };
    if (!found.has(keyOf(all))) found.set(keyOf(all), { info: all, choice });
  }
  const webgl = onWebgpu ? probeWebgl() : { ok: true, name: webglName(backend.gl ?? null) };

  // WebGL tells the product name. It is only certain to be the same GPU if there is just one of that maker.
  const hardware = [...found.values()].filter(({ info }) => !isSoftware(info));
  const label = (info: AdapterInfo) => {
    const alone = hardware.filter((o) => o.info.vendor === info.vendor).length === 1;
    const maker = NAMES[info.vendor ?? ''];
    return !info.description && !isSoftware(info) && alone && maker && webgl.name.toLowerCase().includes(maker.toLowerCase()) ? webgl.name : nameOf(info);
  };

  let used = 'webgl';
  if (onWebgpu) {
    const wanted = params.get('gpu');
    const info = backend.device?.adapterInfo ?? [...found.values()].find((o) => o.choice === wanted)?.info ?? [...found.values()][0]?.info ?? {};
    used = keyOf(info);
    if (!found.has(used)) found.set(used, { info, choice: CHOICES.find((c) => c === wanted) ?? 'high-performance' });
  }
  const options: Option[] = [...found].map(([key, { info, choice }]) => ({
    key,
    label: label(info),
    detail: isSoftware(info) ? 'WebGPU, very slow' : 'WebGPU',
    go: (p) => { p.delete('backend'); p.set('gpu', choice); },
  }));
  if (webgl.ok) options.push({ key: 'webgl', label: webgl.name || 'Unknown GPU', detail: 'WebGL2', go: (p) => { p.delete('gpu'); p.set('backend', 'webgl'); } });

  const current = options.find((o) => o.key === used)!;
  button.textContent = `${onWebgpu ? 'WebGPU' : 'WebGL2'} · ${current.label}`;
  button.hidden = false;

  for (const o of options) {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('aria-pressed', String(o === current));
    const detail = document.createElement('small');
    detail.textContent = o === current ? `${o.detail}, in use` : o.detail;
    item.append(o.label, detail);
    item.addEventListener('click', () => {
      if (o === current) return toggle(false);
      // The whole scene lives on the GPU, so switching starts over.
      const next = new URLSearchParams(location.search);
      o.go(next);
      location.search = next.toString();
    });
    menu.append(item);
  }
  const note = document.createElement('p');
  note.textContent = hardware.length > 1
    ? 'Switching reloads the page.'
    : 'Switching reloads the page. A GPU that is missing here can only be chosen in the graphics settings of the system or browser.';
  menu.append(note);

  const toggle = (open: boolean) => {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => toggle(!!menu.hidden));
  addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target as Node) && e.target !== button) toggle(false);
  });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || menu.hidden) return;
    toggle(false);
    button.focus();
  });
}
