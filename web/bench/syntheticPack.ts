/** A made-up pack served from memory: no game data, same content on every run. */
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import {
  POI_TYPES,
  type CelestialBodyData,
  type MapAssetCatalog,
  type PoiManifest,
  type PoiSummaryData,
  type UniverseSystemData,
} from '../src/types/assets';

export const BENCH_BASE = '/bench-pack';
export const DETAIL_BODY_ID = 'planet-0-moon-0';

const MODEL_COUNT = 10;
const MODULES_PER_POI = 12;
const ORBITAL = new Set(['station', 'restStop', 'jumpGate', 'lagrangePoint', 'transitPoint', 'commArray', 'orbitalMarker', 'asteroidBase', 'asteroidCluster']);

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface SyntheticPack {
  system: UniverseSystemData;
  catalog: MapAssetCatalog;
  detailIds: string[];
}

export async function installSyntheticPack(poiCount: number, detailCount: number): Promise<SyntheticPack> {
  const rand = seeded(7);
  const bodies: CelestialBodyData[] = [];
  const star: CelestialBodyData = {
    id: 'bench-star', name: 'Bench', kind: 'star', position: { x: 0, y: 0, z: 0 }, radiusMeters: 6e8,
  };
  for (let p = 0; p < 6; p++) {
    const orbit = 1.2e10 + p * 7e9;
    const a = rand() * Math.PI * 2;
    const position = { x: Math.cos(a) * orbit, y: 0, z: Math.sin(a) * orbit };
    const id = `planet-${p}`;
    bodies.push({ id, name: `Planet ${p}`, kind: 'planet', parentId: star.id, position, radiusMeters: 1e6, orbitRadiusMeters: orbit });
    for (let m = 0; m < 3; m++) {
      const mo = 3e7 + m * 2e7;
      const ma = rand() * Math.PI * 2;
      bodies.push({
        id: `${id}-moon-${m}`, name: `Moon ${p}-${m}`, kind: 'moon', parentId: id, radiusMeters: 3e5, orbitRadiusMeters: mo,
        position: { x: position.x + Math.cos(ma) * mo, y: 0, z: position.z + Math.sin(ma) * mo },
      });
    }
  }

  const pois: PoiSummaryData[] = [];
  const place = (body: CelestialBodyData, dir: THREE.Vector3, scale: number) => ({
    x: body.position.x + dir.x * body.radiusMeters * scale,
    y: body.position.y + dir.y * body.radiusMeters * scale,
    z: body.position.z + dir.z * body.radiusMeters * scale,
  });
  const detailBody = bodies.find((b) => b.id === DETAIL_BODY_ID)!;
  const detailIds: string[] = [];
  for (let i = 0; i < poiCount; i++) {
    const detailed = i < detailCount;
    const poiType = detailed ? 'outpost' : POI_TYPES[i % POI_TYPES.length];
    const orbital = ORBITAL.has(poiType);
    const body = detailed ? detailBody : bodies[i % bodies.length];
    // Detailed POIs sit in one 40 km patch, so most compete for the shared budget at once.
    const dir = detailed
      ? new THREE.Vector3(1, (rand() - 0.5) * 0.13, (rand() - 0.5) * 0.13).normalize()
      : new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
    const id = `bench-poi-${i}`;
    if (detailed) detailIds.push(id);
    pois.push({
      id, name: `${poiType} ${i}`, category: orbital ? 'poi' : 'outpost', systemId: 'bench', parentBodyId: body.id,
      poiType, frameType: orbital ? 'orbital' : 'surface', quantumTarget: i % 5 === 0,
      position: place(body, dir, orbital ? 1.5 + rand() * 4 : 1),
    });
  }

  const system: UniverseSystemData = { id: 'bench', name: 'Bench', star, bodies, pois };
  const catalog: MapAssetCatalog = {
    version: '2',
    systems: [{ id: 'bench', name: 'Bench', path: 'universe/bench.json' }],
    pois: detailIds.map((id) => ({
      id, name: id, systemId: 'bench', path: `pois/${id}/manifest.json`, category: 'outpost', hasDetailedModel: true,
    })),
  };

  const models = await Promise.all(Array.from({ length: MODEL_COUNT }, (_, i) => makeModel(i)));
  const manifestOf = (id: string): PoiManifest => {
    const index = Number(id.split('-').pop());
    const poi = pois[index];
    return {
      id, name: poi.name, systemId: 'bench', parentBodyId: poi.parentBodyId ?? undefined,
      // Relative to the body, like real manifests
      origin: {
        x: poi.position.x - detailBody.position.x,
        y: poi.position.y - detailBody.position.y,
        z: poi.position.z - detailBody.position.z,
      },
      boundingRadiusMeters: 400,
      modules: Array.from({ length: MODULES_PER_POI }, (_, m) => ({
        id: `${id}-m${m}`,
        assetPath: `modules/bench-${(index + m) % MODEL_COUNT}.glb`,
        position: [((m % 4) - 1.5) * 90, 0, (Math.floor(m / 4) - 1) * 90] as [number, number, number],
        category: 'outpost',
      })),
    };
  };

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (!url.pathname.startsWith(`${BENCH_BASE}/`)) return realFetch(input, init);
    const path = url.pathname.slice(BENCH_BASE.length + 1);
    const model = /^modules\/bench-(\d+)\.glb$/.exec(path);
    if (model) return new Response(models[Number(model[1])].slice(0));
    const manifest = /^pois\/([^/]+)\/manifest\.json$/.exec(path);
    if (manifest) return Response.json(manifestOf(manifest[1]));
    return new Response(null, { status: 404 });
  };
  return { system, catalog, detailIds };
}

function makeModel(i: number): Promise<ArrayBuffer> {
  const mesh = new THREE.Mesh(
    new THREE.TorusKnotGeometry(24, 7 + (i % 4), 420, 24),
    new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / MODEL_COUNT, 0.4, 0.5) }),
  );
  mesh.position.y = 40;
  return new GLTFExporter().parseAsync(mesh, { binary: true }) as Promise<ArrayBuffer>;
}
