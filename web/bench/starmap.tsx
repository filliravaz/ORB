/**
 * Star map benchmark. With the dev server running, open /bench/starmap.html
 *   ?pois=3000&detailed=50   synthetic load, results on the page and in window.benchResults
 *   ?ui&base=/map-assets     the real star map screen on a real pack, without login
 */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import { SimpleView } from '../src/components/simple/SimpleView';
import { sharedAssetRequestManager } from '../src/map/shared/AssetRequestManager';
import { StarmapEngine } from '../src/map/simple/StarmapEngine';
import { StarmapLabelLayer } from '../src/components/simple/StarmapLabelLayer';
import { buildStarmapTree } from '../src/components/simple/starmapModel';
import { useViewStore } from '../src/store/viewStore';
import type { MapAssetCatalog } from '../src/types/assets';
import { BENCH_BASE, DETAIL_BODY_ID, installSyntheticPack } from './syntheticPack';

const params = new URLSearchParams(location.search);
const root = document.getElementById('root')!;
root.style.cssText = 'position:fixed;inset:0;display:flex';

const SETTLE_MS = 2500;
const SAMPLE_MS = 5000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (params.has('ui')) await showUi();
else await runBenchmark();

async function showUi() {
  const base = params.get('base') ?? '/map-assets';
  const catalog = (await (await fetch(`${base}/catalog.json`)).json()) as MapAssetCatalog;
  useViewStore.setState({
    assetBaseUrl: base,
    assetCatalog: catalog,
    assetStatus: 'ready',
    activeView: 'simple',
    activeSystemId: params.get('system') ?? catalog.systems[0].id,
  });
  createRoot(root).render(<SimpleView />);
}

/** Frame intervals while the camera is dragged, as fps percentiles (p5 = the slow frames). */
async function sampleFps(canvas: HTMLElement, drag: boolean) {
  const frames: number[] = [];
  const pointer = (type: string, x: number) =>
    canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 300, button: 0, pointerId: 1, bubbles: true }));
  // Synthetic pointers cannot be captured
  canvas.setPointerCapture = () => {};
  const start = performance.now();
  let last = start;
  let x = 400;
  if (drag) pointer('pointerdown', x);
  while (last - start < SAMPLE_MS) {
    const now = await new Promise<number>(requestAnimationFrame);
    frames.push(now - last);
    last = now;
    if (drag) pointer('pointermove', (x += 2));
  }
  if (drag) pointer('pointerup', x);
  frames.sort((a, b) => a - b);
  const fpsAt = (q: number) => Math.round(1000 / frames[Math.floor(q * (frames.length - 1))]);
  return { p50: fpsAt(0.5), p5: fpsAt(0.95), p1: fpsAt(0.99) };
}

async function runBenchmark() {
  const poiCount = Number(params.get('pois') ?? 3000);
  const pack = await installSyntheticPack(poiCount, Number(params.get('detailed') ?? 50));

  const host = document.createElement('div');
  const overlay = document.createElement('div');
  const report = document.createElement('pre');
  host.style.cssText = overlay.style.cssText = 'position:absolute;inset:0;overflow:hidden';
  overlay.style.pointerEvents = 'none';
  report.style.cssText =
    'position:absolute;left:8px;top:8px;padding:8px;background:#000c;color:#fff;font:12px monospace;z-index:9';
  root.append(host, overlay, report);

  const labels = new StarmapLabelLayer(overlay);
  labels.setTree(buildStarmapTree(pack.system));
  const engine = new StarmapEngine(host, { onLabelsFrame: (l) => labels.render(l) });
  (window as unknown as { benchEngine: unknown }).benchEngine = engine;
  engine.setGraphicsMode('standard'); // the default, holo, loads no 3D models
  engine.setCatalogPois(pack.catalog.pois);
  engine.setSystem(pack.system, BENCH_BASE);
  const canvas = host.querySelector('canvas')!;
  const all = new Set(pack.system.pois!.map((p) => p.id));

  const scenarios: [name: string, setup: () => void][] = [
    ['system view', () => engine.resetCamera()],
    ['system view, every POI filtered in', () => engine.setPoiFilter(all)],
    ['moon with its POIs', () => { engine.setPoiFilter(null); engine.flyToBody(DETAIL_BODY_ID); }],
    ['ground, detailed POIs streaming', () => engine.flyToPoi(pack.detailIds[0])],
    ['ground, detailed POIs loaded', () => {}],
    ['back in system view', () => engine.resetCamera()],
  ];

  const results = [];
  for (const [name, setup] of scenarios) {
    report.textContent = `Running: ${name}`;
    setup();
    await sleep(name.endsWith('streaming') ? 0 : SETTLE_MS);
    const fps = await sampleFps(canvas, true);
    const { frameCpuMs, drawCalls, triangles, geometries, textures } = engine.getRenderStats();
    const net = sharedAssetRequestManager.getStats();
    const heap = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    results.push({
      name,
      fpsP50: fps.p50, fpsP5: fps.p5, fpsP1: fps.p1,
      cpuP50: +frameCpuMs.p50.toFixed(2), cpuP95: +frameCpuMs.p95.toFixed(2),
      drawCalls, triangles, geometries, textures,
      labels: [...overlay.children].filter((el) => (el as HTMLElement).style.display !== 'none').length,
      fetchedMiB: +(net.bytesFetched / 2 ** 20).toFixed(1),
      heapMiB: heap ? Math.round(heap / 2 ** 20) : null,
    });
  }
  (window as unknown as { benchResults: unknown }).benchResults = results;
  // Browsers give a page they consider hidden one frame per second, whatever document.hidden says.
  const throttled = results.some((r) => r.fpsP5 <= 2);
  report.textContent = (throttled ? 'INVALID: the browser throttled this page, keep it in view\n' : '') +
    results.map((r) => JSON.stringify(r)).join('\n');
  console.table(results);
}
