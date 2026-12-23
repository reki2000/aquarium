// Render the running dev server headlessly and save screenshots for visual checks.
// Usage: node scripts/screenshot.mjs [baseUrl] [outDir]   (npm run dev must be running)
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:5173/';
const outDir = process.argv[3] ?? 'screenshots';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  // Optional: reuse an already-downloaded Chromium (e.g. CHROME_PATH=~/.cache/ms-playwright/chromium-XXXX/chrome-linux64/chrome).
  executablePath: process.env.CHROME_PATH || undefined,
  args: [
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

// SHOT_QUERY appends URL params to every shot, e.g. SHOT_QUERY='quality=low&backend=webgl'.
// Headless rendering is slow, so keep the page from lowering its resolution.
const q = `?adaptive=off&camera=orbit${process.env.SHOT_QUERY ? `&${process.env.SHOT_QUERY}` : ''}`;
const tag = process.env.SHOT_QUERY ? `-${process.env.SHOT_QUERY.replace(/[^a-z0-9]+/gi, '_')}` : '';
/** Side-on close-up of one individual (use with freeze in SHOT_QUERY so it stays in frame). */
const portrait = (species) => `(() => {
  const { colony, terrain, camera, controls } = window.__aqualium;
  const s = colony.shrimp.find((o) => o.species === '${species}');
  for (const o of colony.shrimp) if (o !== s && Math.hypot(o.brain.x + 0.012, o.brain.z - 0.115) < 0.08) o.brain.x = 0.25;
  const b = s.brain;
  Object.assign(b, { x: -0.012, z: 0.115, y: terrain.surface(-0.012, 0.115), heading: -1.45, activity: 'graze', timer: 99 });
  for (let i = 0; i < 60; i++) colony.update(1 / 60);
  const p = s.object.position.clone();
  p.y += b.length * 0.17;
  controls.minDistance = 0.01;
  controls.target.copy(p);
  camera.position.copy(p).add({ x: 0, y: b.length * 0.34, z: b.length * 2 });
  document.querySelector('.lil-gui').style.display = 'none';
})()`;
const shots = [
  { name: `overview${tag}`, query: q },
  { name: `macro${tag}`, query: q, setup: `window.__aqualium.watch('cherry');` },
  ...['cherry', 'amano', 'bee'].map((id) => ({ name: `${id}${tag}`, query: q, setup: portrait(id) })),
];

const timeout = Number(process.env.SHOT_TIMEOUT ?? 180_000);
// SHOT_ONLY=cherry,macro limits which shots are taken.
const only = process.env.SHOT_ONLY?.split(',');
try {
  for (const shot of shots.filter((s) => !only || only.some((o) => s.name.startsWith(o)))) {
    await page.goto(`${base}${shot.query}`);
    await page.waitForFunction(() => window.__aqualium?.debug?.ready, null, { timeout });
    if (shot.setup) await page.evaluate(shot.setup);
    await page.waitForFunction((n) => window.__aqualium.debug.frames > n, Number(process.env.SHOT_FRAMES ?? 40), { timeout });
    await page.screenshot({ path: `${outDir}/${shot.name}.png`, timeout });
    console.log(`saved ${outDir}/${shot.name}.png — ${await page.textContent('#status')}`);
  }
} catch (e) {
  await page.screenshot({ path: `${outDir}/failure.png` }).catch(() => {});
  console.error(`FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  console.log([...new Set(logs)].slice(0, 60).join('\n'));
  await browser.close();
}
