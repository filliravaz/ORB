import * as THREE from 'three';
import type { PoiSummaryData } from '../../types/assets.ts';

export type GateLook = 'open' | 'closed' | 'unknown';

/** An unknown gate keeps the colour of its POI type. */
export const GATE_COLORS: Record<Exclude<GateLook, 'unknown'>, string> = {
  open: '#4ade80',
  closed: '#f87171',
};

export function gateLookOf(poi: Pick<PoiSummaryData, 'gateState'>): GateLook {
  return poi.gateState ?? 'unknown';
}

export interface PoiMarker {
  /** Position relative to the camera, scene units. */
  view: { x: number; y: number; z: number };
  viewDist: number;
  color: THREE.Color;
  /** Set for jump gates only. */
  gate: GateLook | null;
  /** Unit direction towards the gate's exit; null when the destination is unknown. */
  exitDir: { x: number; y: number; z: number } | null;
}

// Marker radius as a fraction of its distance, so markers keep their size on screen.
const MARKER_SIZE = 0.0075;
const MARKER_SIZE_HOVERED = 0.0095;
const MARKER_SIZE_SELECTED = 0.011;

const LINK_SEGMENTS = 14;
/** Curve plus the two strokes of the arrow head. */
const LINK_VERTICES = (LINK_SEGMENTS + 2) * 2;
/** Length of a gate link in marker radii. */
const LINK_LENGTH = 14;

const WHITE = new THREE.Color(0xffffff);

/** One instanced draw call. Only the first `count` instances are drawn and uploaded. */
class MarkerBatch {
  public readonly mesh: THREE.InstancedMesh;
  private readonly matrices: Float32Array;
  private readonly colors: Float32Array;
  private readonly colorAttr: THREE.InstancedBufferAttribute;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number) {
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.matrices = this.mesh.instanceMatrix.array as Float32Array;
    this.colors = new Float32Array(capacity * 3);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colors, 3);
    this.mesh.instanceColor = this.colorAttr;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    // Instances move with the camera every frame, so cached bounds would be wrong. The caller
    // only adds what should be drawn.
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  /** `basis` holds the three axes of the instance (column-major 3x3), scaled by `size`. */
  public add(
    p: { x: number; y: number; z: number },
    basis: Float32Array,
    size: number,
    color: THREE.Color,
  ): void {
    const i = this.mesh.count++;
    const m = this.matrices;
    const o = i * 16;
    for (let c = 0; c < 3; c++) {
      m[o + c * 4] = basis[c * 3] * size;
      m[o + c * 4 + 1] = basis[c * 3 + 1] * size;
      m[o + c * 4 + 2] = basis[c * 3 + 2] * size;
      m[o + c * 4 + 3] = 0;
    }
    m[o + 12] = p.x;
    m[o + 13] = p.y;
    m[o + 14] = p.z;
    m[o + 15] = 1;
    this.colors[i * 3] = color.r;
    this.colors[i * 3 + 1] = color.g;
    this.colors[i * 3 + 2] = color.b;
  }

  public commit(): void {
    const { count, instanceMatrix } = this.mesh;
    this.mesh.visible = count > 0;
    if (count === 0) return;
    instanceMatrix.clearUpdateRanges();
    instanceMatrix.addUpdateRange(0, count * 16);
    instanceMatrix.needsUpdate = true;
    this.colorAttr.clearUpdateRanges();
    this.colorAttr.addUpdateRange(0, count * 3);
    this.colorAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}

/**
 * Every POI marker of a system in five draw calls: gems, flat rings, jump gate hoops, the bar
 * across closed gates, and the links towards the gates' exits.
 */
export class PoiMarkerLayer {
  public readonly root = new THREE.Group();

  private readonly gems: MarkerBatch;
  private readonly rings: MarkerBatch;
  private readonly hoops: MarkerBatch;
  private readonly bars: MarkerBatch;
  private readonly batches: MarkerBatch[];
  private readonly links: THREE.LineSegments;
  private readonly linkPositions: Float32Array;
  private readonly linkColors: Float32Array;
  private linkVertices = 0;

  // Instance axes shared by all markers of a kind; refreshed once per frame.
  private readonly spinBasis = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private readonly flatBasis = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private readonly facingBasis = new Float32Array(9);
  private readonly facingMatrix = new THREE.Matrix4();
  private readonly tint = new THREE.Color();
  private pulse = 1;

  constructor(markerCapacity: number, gateCapacity: number) {
    this.root.name = 'PoiMarkers';
    const ringGeo = new THREE.RingGeometry(1.35, 1.65, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const barGeo = new THREE.BoxGeometry(3.3, 0.34, 0.1);
    barGeo.rotateZ(Math.PI / 4);

    this.gems = new MarkerBatch(
      new THREE.OctahedronGeometry(1, 0),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92 }),
      markerCapacity,
    );
    this.rings = new MarkerBatch(
      ringGeo,
      new THREE.MeshBasicMaterial({
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      }),
      markerCapacity,
    );
    this.hoops = new MarkerBatch(
      new THREE.TorusGeometry(1.75, 0.2, 6, 28),
      new THREE.MeshBasicMaterial(),
      gateCapacity,
    );
    this.bars = new MarkerBatch(barGeo, new THREE.MeshBasicMaterial(), gateCapacity);
    this.batches = [this.gems, this.rings, this.hoops, this.bars];
    for (const batch of this.batches) this.root.add(batch.mesh);

    this.linkPositions = new Float32Array(gateCapacity * LINK_VERTICES * 3);
    this.linkColors = new Float32Array(gateCapacity * LINK_VERTICES * 4);
    const linkGeo = new THREE.BufferGeometry();
    linkGeo.setAttribute('position', new THREE.BufferAttribute(this.linkPositions, 3));
    linkGeo.setAttribute('color', new THREE.BufferAttribute(this.linkColors, 4));
    this.links = new THREE.LineSegments(
      linkGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }),
    );
    this.links.frustumCulled = false;
    this.links.visible = false;
    this.root.add(this.links);
  }

  public begin(elapsedSec: number, cameraQuaternion: THREE.Quaternion): void {
    for (const batch of this.batches) batch.mesh.count = 0;
    this.linkVertices = 0;

    const c = Math.cos(elapsedSec * 0.9);
    const s = Math.sin(elapsedSec * 0.9);
    this.spinBasis[0] = c;
    this.spinBasis[2] = -s;
    this.spinBasis[6] = s;
    this.spinBasis[8] = c;
    this.pulse = 1.2 + 0.15 * Math.sin(elapsedSec * 3);

    const e = this.facingMatrix.makeRotationFromQuaternion(cameraQuaternion).elements;
    for (let col = 0; col < 3; col++) {
      for (let row = 0; row < 3; row++) this.facingBasis[col * 3 + row] = e[col * 4 + row];
    }
  }

  public add(marker: PoiMarker, selected: boolean, hovered: boolean): void {
    const factor = selected ? MARKER_SIZE_SELECTED : hovered ? MARKER_SIZE_HOVERED : MARKER_SIZE;
    const size = Math.max(marker.viewDist * factor, 1e-5);
    const color = hovered ? this.tint.copy(marker.color).lerp(WHITE, 0.45) : marker.color;

    if (!marker.gate) {
      this.gems.add(marker.view, this.spinBasis, size, color);
      this.rings.add(marker.view, this.flatBasis, size * this.pulse, color);
      return;
    }
    this.hoops.add(marker.view, this.facingBasis, size, color);
    if (marker.gate === 'closed') this.bars.add(marker.view, this.facingBasis, size, color);
    else this.gems.add(marker.view, this.spinBasis, size * 0.7, color);
    if (marker.exitDir) this.addLink(marker, size, color);
  }

  /** Fading arc that leaves the gate towards its exit and ends in an arrow; dashed when closed. */
  private addLink(marker: PoiMarker, size: number, color: THREE.Color): void {
    const { view, exitDir: d } = marker;
    if (!d) return;
    const length = size * LINK_LENGTH;
    const x = (t: number) => view.x + d.x * length * t;
    const y = (t: number) => view.y + d.y * length * t + length * t * (1 - t);
    const z = (t: number) => view.z + d.z * length * t;
    for (let i = 0; i < LINK_SEGMENTS; i++) {
      if (marker.gate === 'closed' && i % 2 === 1) continue;
      const a = i / LINK_SEGMENTS;
      const b = (i + 1) / LINK_SEGMENTS;
      this.linkVertex(x(a), y(a), z(a), color, 0.25 + 0.65 * a);
      this.linkVertex(x(b), y(b), z(b), color, 0.25 + 0.65 * b);
    }
    // Arrow head: two strokes back along the curve, opened sideways as seen from the camera.
    const back = 1 - 1.5 / LINK_SEGMENTS;
    let px = d.y * view.z - d.z * view.y;
    let py = d.z * view.x - d.x * view.z;
    let pz = d.x * view.y - d.y * view.x;
    const spread = (size * 0.8) / (Math.hypot(px, py, pz) || 1);
    px *= spread;
    py *= spread;
    pz *= spread;
    for (let side = -1; side <= 1; side += 2) {
      this.linkVertex(x(1), y(1), z(1), color, 0.9);
      this.linkVertex(x(back) + px * side, y(back) + py * side, z(back) + pz * side, color, 0.9);
    }
  }

  private linkVertex(x: number, y: number, z: number, color: THREE.Color, alpha: number): void {
    const v = this.linkVertices++;
    this.linkPositions[v * 3] = x;
    this.linkPositions[v * 3 + 1] = y;
    this.linkPositions[v * 3 + 2] = z;
    this.linkColors[v * 4] = color.r;
    this.linkColors[v * 4 + 1] = color.g;
    this.linkColors[v * 4 + 2] = color.b;
    this.linkColors[v * 4 + 3] = alpha;
  }

  public end(): void {
    for (const batch of this.batches) batch.commit();
    this.links.visible = this.linkVertices > 0;
    if (!this.links.visible) return;
    this.links.geometry.setDrawRange(0, this.linkVertices);
    this.links.geometry.attributes.position.needsUpdate = true;
    this.links.geometry.attributes.color.needsUpdate = true;
  }

  public dispose(): void {
    for (const batch of this.batches) batch.dispose();
    this.links.geometry.dispose();
    (this.links.material as THREE.Material).dispose();
  }
}
