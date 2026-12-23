import * as THREE from 'three';

export type TacticalLook = 'holo' | 'clay' | 'textured';

export interface TacticalMaterialBundle {
  readonly slicePlane: THREE.Plane;
  readonly holoMesh: THREE.MeshStandardMaterial;
  readonly holoEdge: THREE.LineBasicMaterial;
  readonly clayMesh: THREE.MeshStandardMaterial;
  readonly clayEdge: THREE.LineBasicMaterial;
  readonly xrayMesh: THREE.MeshStandardMaterial;
  readonly xrayEdge: THREE.LineBasicMaterial;
  readonly terrainHolo: THREE.MeshStandardMaterial;
  dispose: () => void;
}

const ORIGINAL_MATERIAL_KEY = '__orbOriginalMaterial';
const TEXTURED_CLIPPED_KEY = '__orbTexturedClippedMaterial';
const EDGE_OVERLAY_KEY = '__orbEdgeOverlay';
const EDGE_ATTACHED_KEY = '__orbEdgeAttached';

export function createTacticalMaterials(
  slicePlane: THREE.Plane,
): TacticalMaterialBundle {
  const holoMesh = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0c2840'),
    emissive: new THREE.Color('#0e4a6b'),
    emissiveIntensity: 0.48,
    roughness: 0.65,
    metalness: 0.15,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: [slicePlane],
    clipShadows: true,
  });

  const holoEdge = new THREE.LineBasicMaterial({
    color: new THREE.Color('#38bdf8'),
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    clippingPlanes: [slicePlane],
  });

  const clayMesh = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#4b5d73'),
    roughness: 0.88,
    metalness: 0.08,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: [slicePlane],
    clipShadows: true,
  });

  const clayEdge = new THREE.LineBasicMaterial({
    color: new THREE.Color('#94a3b8'),
    transparent: true,
    opacity: 0.24,
    clippingPlanes: [slicePlane],
  });

  const xrayMesh = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0f3b52'),
    emissive: new THREE.Color('#0284c7'),
    emissiveIntensity: 0.35,
    roughness: 0.5,
    metalness: 0.1,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    side: THREE.DoubleSide,
    clippingPlanes: [slicePlane],
  });

  const xrayEdge = new THREE.LineBasicMaterial({
    color: new THREE.Color('#7dd3fc'),
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    clippingPlanes: [slicePlane],
  });

  const terrainHolo = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0a1f33'),
    emissive: new THREE.Color('#0c4a6e'),
    emissiveIntensity: 0.3,
    roughness: 0.9,
    metalness: 0.05,
    wireframe: true,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    clippingPlanes: [slicePlane],
  });

  return {
    slicePlane,
    holoMesh,
    holoEdge,
    clayMesh,
    clayEdge,
    xrayMesh,
    xrayEdge,
    terrainHolo,
    dispose() {
      holoMesh.dispose();
      holoEdge.dispose();
      clayMesh.dispose();
      clayEdge.dispose();
      xrayMesh.dispose();
      xrayEdge.dispose();
      terrainHolo.dispose();
    },
  };
}

function hasUsableTexture(
  material: THREE.Material | THREE.Material[],
): boolean {
  const list = Array.isArray(material) ? material : [material];
  return list.some((mat) => {
    const candidate = mat as THREE.MeshStandardMaterial;
    return Boolean(
      candidate.vertexColors ||
      candidate.map ||
        candidate.normalMap ||
        candidate.emissiveMap ||
        candidate.roughnessMap,
    );
  });
}

function cloneWithClipping(
  material: THREE.Material | THREE.Material[],
  slicePlane: THREE.Plane,
): THREE.Material | THREE.Material[] {
  const apply = (mat: THREE.Material): THREE.Material => {
    const cloned = mat.clone();
    cloned.clippingPlanes = [slicePlane];
    cloned.clipShadows = true;
    // Vertex-coloured models are thinned city geometry: their stored normals are smeared across
    // hard corners and read as dark shards, so light them per face instead.
    if (cloned.vertexColors) (cloned as THREE.MeshStandardMaterial).flatShading = true;
    cloned.needsUpdate = true;
    return cloned;
  };
  return Array.isArray(material) ? material.map(apply) : apply(material);
}

/**
 * EdgesGeometry is computed synchronously on the main thread; on dense modules it
 * costs over a second per mesh, so meshes above this triangle count get no edge overlay.
 */
const EDGE_OVERLAY_MAX_TRIANGLES = 12_000;

function ensureEdgeOverlay(
  mesh: THREE.Mesh,
  material: THREE.LineBasicMaterial,
): THREE.LineSegments | undefined {
  if (!mesh.userData[EDGE_ATTACHED_KEY] && mesh.geometry) {
    const geom = mesh.geometry;
    const triangles = Math.floor((geom.getIndex()?.count ?? geom.getAttribute('position')?.count ?? 0) / 3);
    if (triangles > EDGE_OVERLAY_MAX_TRIANGLES) {
      return undefined;
    }
    const edgesGeom = new THREE.EdgesGeometry(geom, 26);
    const edgeLines = new THREE.LineSegments(edgesGeom, material);
    edgeLines.userData[EDGE_OVERLAY_KEY] = true;
    edgeLines.raycast = () => {};
    mesh.add(edgeLines);
    mesh.userData[EDGE_ATTACHED_KEY] = edgeLines;
  }
  return mesh.userData[EDGE_ATTACHED_KEY] as THREE.LineSegments | undefined;
}

/**
 * Applies the selected tactical look + X-Ray mode to every mesh under `root`.
 * Lazily attaches `EdgesGeometry` line overlays once per mesh so switching
 * looks is instantaneous and allocation-free after the initial pass.
 */
/** Edge overlay work postponed to a frame-budgeted queue (see `runDeferredEdgeJob`). */
export interface DeferredEdgeJob {
  mesh: THREE.Mesh;
  material: THREE.LineBasicMaterial;
  renderOrder?: number;
  /** Mesh material at enqueue time; the job is dropped if the look changed since. */
  expectedMaterial: THREE.Material | THREE.Material[];
}

function attachEdges(
  mesh: THREE.Mesh,
  material: THREE.LineBasicMaterial,
  renderOrder: number | undefined,
  deferred: DeferredEdgeJob[] | undefined,
): void {
  if (deferred) {
    deferred.push({ mesh, material, renderOrder, expectedMaterial: mesh.material });
    return;
  }
  const edgeLines = ensureEdgeOverlay(mesh, material);
  if (edgeLines) {
    edgeLines.visible = true;
    edgeLines.material = material;
    if (renderOrder !== undefined) edgeLines.renderOrder = renderOrder;
  }
}

/** Runs one deferred edge job (EdgesGeometry build) unless the mesh's look has changed. */
export function runDeferredEdgeJob(job: DeferredEdgeJob): void {
  if (job.mesh.material !== job.expectedMaterial) return;
  attachEdges(job.mesh, job.material, job.renderOrder, undefined);
}

/**
 * Applies the selected tactical look + X-Ray mode to every mesh under `root`.
 * With `deferredEdges`, edge overlays are queued instead of built inline so large
 * streamed batches do not stall a frame.
 */
export function applyTacticalMaterials(
  root: THREE.Object3D,
  bundle: TacticalMaterialBundle,
  look: TacticalLook,
  xray: boolean,
  deferredEdges?: DeferredEdgeJob[],
): void {
  const meshes: THREE.Mesh[] = [];

  root.traverse((obj) => {
    if (obj.userData[EDGE_OVERLAY_KEY]) {
      return;
    }
    if (obj instanceof THREE.Mesh) {
      if (obj.userData.__orbTerrainMesh) {
        obj.material = bundle.terrainHolo;
        return;
      }
      meshes.push(obj);
    }
  });

  for (const mesh of meshes) {
    if (!(ORIGINAL_MATERIAL_KEY in mesh.userData)) {
      mesh.userData[ORIGINAL_MATERIAL_KEY] = mesh.material;
    }

    if (xray) {
      mesh.material = bundle.xrayMesh;
      mesh.renderOrder = 1;
      attachEdges(mesh, bundle.xrayEdge, 2, deferredEdges);
      continue;
    }

    mesh.renderOrder = 0;

    if (look === 'holo') {
      mesh.material = bundle.holoMesh;
      attachEdges(mesh, bundle.holoEdge, 1, deferredEdges);
    } else if (look === 'clay') {
      mesh.material = bundle.clayMesh;
      attachEdges(mesh, bundle.clayEdge, 0, deferredEdges);
    } else {
      const original = mesh.userData[ORIGINAL_MATERIAL_KEY] as
        | THREE.Material
        | THREE.Material[];
      if (mesh.userData.__orbKeepMaterial || hasUsableTexture(original)) {
        if (!(TEXTURED_CLIPPED_KEY in mesh.userData)) {
          mesh.userData[TEXTURED_CLIPPED_KEY] = cloneWithClipping(
            original,
            bundle.slicePlane,
          );
        }
        mesh.material = mesh.userData[TEXTURED_CLIPPED_KEY] as
          | THREE.Material
          | THREE.Material[];
        const edgeLines = mesh.userData[EDGE_ATTACHED_KEY] as
          | THREE.LineSegments
          | undefined;
        if (edgeLines) {
          edgeLines.visible = false;
        }
      } else {
        // Fallback to clay if the GLB or synthetic geometry has no textures.
        mesh.material = bundle.clayMesh;
        attachEdges(mesh, bundle.clayEdge, undefined, deferredEdges);
      }
    }
  }
}

/**
 * Disposes any cloned textured materials and edge overlay geometries attached
 * under a POI root group before removing it from the scene.
 */
export function disposeTacticalRoot(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj.userData[EDGE_OVERLAY_KEY] && obj instanceof THREE.LineSegments) {
      obj.geometry.dispose();
      return;
    }

    if (obj instanceof THREE.Mesh) {
      const cloned = obj.userData[TEXTURED_CLIPPED_KEY] as
        | THREE.Material
        | THREE.Material[]
        | undefined;
      if (cloned) {
        if (Array.isArray(cloned)) {
          for (const m of cloned) m.dispose();
        } else {
          cloned.dispose();
        }
      }
    }
  });
}
