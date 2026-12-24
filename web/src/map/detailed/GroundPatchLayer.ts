import * as THREE from 'three';
import type { PoiManifest } from '../../types/assets';
import { createTerrainMaterial } from '../terrain/TerrainMaterial';
import { terrainBodyColors } from '../terrain/terrainBodyData';
import type { GroundPatchReply, GroundPatchRequest } from './groundPatchWorker';
import { outpostPad } from '../simple/groundedPoiHelpers';

/** The terrain under the loaded POI. Built lazily in a worker; dropped on POI switch. */
export class GroundPatchLayer {
  readonly rootGroup = new THREE.Group();
  /** Half side of the current patch in metres (0 while there is none). */
  halfSize = 0;
  private groundY = 0;
  private worker: Worker | null = null;
  private pending: GroundPatchRequest | null = null;
  private readonly slicePlane: THREE.Plane;
  private readonly onReady: () => void;

  constructor(slicePlane: THREE.Plane, onReady: () => void) {
    this.slicePlane = slicePlane;
    this.onReady = onReady;
    this.rootGroup.name = 'orb-ground-patch';
  }

  get ready(): boolean {
    return this.rootGroup.visible && this.rootGroup.children.length > 0;
  }

  setPoi(manifest: PoiManifest | null, baseUrl: string): void {
    this.clear();
    if (!manifest) return;
    const { parentBodyId, origin, systemId } = manifest;
    if (!parentBodyId || !origin || !systemId || Math.hypot(origin.x, origin.y, origin.z) < 1) return;
    const focus = (manifest.modules ?? [])
      .filter((m) => Math.hypot(m.position[0], m.position[2]) > 3_000)
      .map((m) => [Math.round(m.position[0] / 500) * 500, Math.round(m.position[2] / 500) * 500] as const);
    const uniqueFocus = [...new Map(focus.map((f) => [`${f[0]},${f[1]}`, f])).values()];
    this.pending = {
      baseUrl: new URL(baseUrl, window.location.href).href,
      systemId,
      bodyId: parentBodyId,
      poi: { origin, rotationQuat: manifest.rotationQuat, pad: outpostPad(manifest.modules), focus: uniqueFocus },
      halfSizeMeters: Math.min(60_000, Math.max(4_000, (manifest.boundingRadiusMeters ?? 0) * 1.2)),
    };
    if (this.rootGroup.visible) this.start();
  }

  /** Cutting below ground level (or below the POI datum) hides the ground: lower floors show. */
  applySlice(enabled: boolean, height: number): void {
    const show = !enabled || height >= Math.max(0, this.groundY) - 0.5;
    for (const mesh of this.rootGroup.children) mesh.visible = show;
  }

  setVisible(visible: boolean): void {
    this.rootGroup.visible = visible;
    if (visible) this.start();
  }

  private start(): void {
    const req = this.pending;
    if (!req) return;
    this.pending = null;
    const worker = new Worker(new URL('./groundPatchWorker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<GroundPatchReply | null>) => {
      if (this.worker !== worker) return;
      this.stopWorker();
      if (event.data) this.mount(event.data, req);
    };
    worker.onerror = (event) => {
      console.warn('[GroundPatchLayer]', event.message);
      this.stopWorker();
    };
    worker.postMessage(req);
  }

  private mount({ patch, bodyName, bodyColor }: GroundPatchReply, req: GroundPatchRequest): void {
    const colors = terrainBodyColors(req.bodyId, bodyName, new THREE.Color(bodyColor));
    const add = (positions: Float32Array, water: boolean): void => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('aPosQ', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aOctNrm', new THREE.BufferAttribute(patch.normals, 2, true));
      if (!water) geometry.setAttribute('aColor', new THREE.BufferAttribute(patch.colors, 4, true));
      geometry.setIndex(new THREE.BufferAttribute(patch.indices, 1));
      const sea = new THREE.Color('#123c5e');
      const material = createTerrainMaterial({
        boxMin: [0, 0, 0],
        boxSize: [1, 1, 1],
        morph: 0,
        tileOrigin: patch.tileOrigin,
        originAltitude: patch.originAltitude,
        heightRange: patch.heightRange,
        // Fixed key light, matching the tactical rig
        sunDir: new THREE.Vector3(55, 85, 45).normalize(),
        nearColor: water ? sea : colors.near,
        midColor: water ? sea : colors.mid,
        farColor: water ? sea : colors.far,
        bedrockColor: water ? sea : colors.bedrock,
        useVertexColors: !water,
      });
      // The height slice cuts the ground too, so lower levels stay visible
      material.clipping = true;
      material.clippingPlanes = [this.slicePlane];
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.rootGroup.add(mesh);
    };
    add(patch.positions, false);
    if (patch.water) add(patch.water, true);
    this.halfSize = req.halfSizeMeters;
    this.groundY = patch.groundY;
    this.onReady();
  }

  private stopWorker(): void {
    this.worker?.terminate();
    this.worker = null;
  }

  clear(): void {
    this.stopWorker();
    this.pending = null;
    this.halfSize = 0;
    for (const child of [...this.rootGroup.children] as THREE.Mesh[]) {
      this.rootGroup.remove(child);
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  }
}
