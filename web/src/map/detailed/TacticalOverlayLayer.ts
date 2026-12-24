import * as THREE from 'three';
import {
  appendBoxEdges,
  appendSphereRings,
  filterOverlayForPoi,
  isTrespassZone,
  killZoneOccupants,
  EMPTY_OVERLAY_DATA,
  type LiftSpec,
  type TacticalOverlayData,
  type Vec3,
  type ZoneKind,
  type ZoneSpec,
} from './tacticalOverlayModel';

/** `trespass` is a display category: restricted zones tagged as trespass areas. */
export type OverlayKind = 'lifts' | ZoneKind | 'trespass';

export const OVERLAY_KINDS: readonly OverlayKind[] = [
  'lifts',
  'kill',
  'restricted',
  'armistice',
  'trespass',
];

export const OVERLAY_COLORS: Record<OverlayKind, string> = {
  lifts: '#38bdf8',
  armistice: '#22c55e',
  restricted: '#f59e0b',
  kill: '#ef4444',
  trespass: '#e879f9',
};

/** Trespass volumes are numerous and nested, so they start hidden. */
const DEFAULT_VISIBLE: Record<OverlayKind, boolean> = {
  lifts: true,
  kill: true,
  restricted: true,
  armistice: true,
  trespass: false,
};

export interface OverlaySummary {
  counts: Record<OverlayKind, number>;
  visible: Record<OverlayKind, boolean>;
  /** Pilot ids currently inside a kill zone. */
  insideKill: string[];
}

const SHAFT_MIN_HEIGHT_M = 3;
const SPHERE_OUTLINE_SEGMENTS = 32;
const LIFT_DISC_RADIUS_M = 1.2;
const LIFT_DISC_SEGMENTS = 24;

/** Fill opacity for solid volumes. Armistice spheres can be 40 km across, so keep them faint. */
const FILL_OPACITY: Partial<Record<OverlayKind, number>> = {
  kill: 0.2,
  restricted: 0.1,
  armistice: 0.06,
};
const LINE_OPACITY: Record<OverlayKind, number> = {
  lifts: 0.95,
  kill: 0.85,
  restricted: 0.8,
  armistice: 0.6,
  trespass: 0.4,
};

type FillBucket = { boxes: ZoneSpec[]; spheres: ZoneSpec[] };

const scratchPos = new THREE.Vector3();
const scratchQuat = new THREE.Quaternion();
const scratchScale = new THREE.Vector3();
const scratchMatrix = new THREE.Matrix4();

/**
 * Renders lifts and zones with a fixed number of draw calls per category:
 * one InstancedMesh per (kind, shape) for solid volumes, one InstancedMesh for
 * lift stops, and one merged LineSegments per category for outlines.
 * Every GPU object it creates is owned here and released by `dispose()`.
 */
export class TacticalOverlayLayer {
  readonly rootGroup = new THREE.Group();

  private readonly groups: Record<OverlayKind, THREE.Group>;
  private readonly visible: Record<OverlayKind, boolean> = { ...DEFAULT_VISIBLE };
  private readonly counts: Record<OverlayKind, number> = {
    lifts: 0,
    kill: 0,
    restricted: 0,
    armistice: 0,
    trespass: 0,
  };

  // Shared across rebuilds; released in dispose().
  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly unitSphere = new THREE.SphereGeometry(1, 24, 16);
  private readonly unitDisc = new THREE.CircleGeometry(LIFT_DISC_RADIUS_M, LIFT_DISC_SEGMENTS).rotateX(-Math.PI / 2);
  private readonly lineMats: Record<OverlayKind, THREE.LineBasicMaterial>;
  private readonly fillMats: Partial<Record<OverlayKind, THREE.MeshBasicMaterial>> = {};
  private readonly discMat: THREE.MeshBasicMaterial;

  // Rebuilt per POI; released in releaseOwned().
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMeshes: THREE.InstancedMesh[] = [];
  private ownedLines: THREE.LineSegments[] = [];

  private data: TacticalOverlayData = EMPTY_OVERLAY_DATA;
  private killZones: ZoneSpec[] = [];
  private insideKill: string[] = [];
  private disposed = false;

  constructor(clipPlane: THREE.Plane) {
    const planes = [clipPlane];

    this.groups = {} as Record<OverlayKind, THREE.Group>;
    this.lineMats = {} as Record<OverlayKind, THREE.LineBasicMaterial>;
    for (const kind of OVERLAY_KINDS) {
      const group = new THREE.Group();
      group.name = `orb-overlay-${kind}`;
      group.visible = this.visible[kind];
      group.frustumCulled = false;
      this.groups[kind] = group;
      this.rootGroup.add(group);

      this.lineMats[kind] = new THREE.LineBasicMaterial({
        color: OVERLAY_COLORS[kind],
        transparent: true,
        opacity: LINE_OPACITY[kind],
        depthWrite: false,
        clippingPlanes: planes,
      });
      const fillOpacity = FILL_OPACITY[kind];
      if (fillOpacity !== undefined) {
        this.fillMats[kind] = new THREE.MeshBasicMaterial({
          color: OVERLAY_COLORS[kind],
          transparent: true,
          opacity: fillOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
          clippingPlanes: planes,
        });
      }
    }
    this.discMat = new THREE.MeshBasicMaterial({
      color: OVERLAY_COLORS.lifts,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      clippingPlanes: planes,
    });
    this.rootGroup.name = 'orb-tactical-overlays';
  }

  /** Replaces the displayed data with the entries of one POI. `null` clears the layer. */
  setPoi(poiId: string | null, data: TacticalOverlayData | null): void {
    if (this.disposed) return;
    this.data = filterOverlayForPoi(data ?? EMPTY_OVERLAY_DATA, poiId);
    this.killZones = this.data.zones.filter((z) => z.kind === 'kill');
    this.insideKill = [];
    this.rebuild();
  }

  setVisible(kind: OverlayKind, visible: boolean): void {
    this.visible[kind] = visible;
    this.groups[kind].visible = visible;
  }

  /** Lift / zone counts for the current POI, used to hide toggles with nothing to show. */
  getSummary(): OverlaySummary {
    return {
      counts: { ...this.counts },
      visible: { ...this.visible },
      insideKill: [...this.insideKill],
    };
  }

  hasKillZones(): boolean {
    return this.killZones.length > 0;
  }

  /**
   * Recomputes which points sit inside a kill zone. Returns true when the
   * list changed, so callers only push React updates on real changes.
   */
  evaluatePoints(points: ReadonlyArray<{ id: string; position: Vec3 }>): boolean {
    if (this.killZones.length === 0) {
      if (this.insideKill.length === 0) return false;
      this.insideKill = [];
      return true;
    }
    const next = killZoneOccupants(this.killZones, points);
    const changed =
      next.length !== this.insideKill.length ||
      next.some((id, i) => id !== this.insideKill[i]);
    if (changed) this.insideKill = next;
    return changed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseOwned();
    this.unitBox.dispose();
    this.unitSphere.dispose();
    this.unitDisc.dispose();
    this.discMat.dispose();
    for (const kind of OVERLAY_KINDS) {
      this.lineMats[kind].dispose();
      this.fillMats[kind]?.dispose();
    }
    this.rootGroup.removeFromParent();
  }

  // ---- building -----------------------------------------------------------

  private rebuild(): void {
    this.releaseOwned();
    for (const kind of OVERLAY_KINDS) this.counts[kind] = 0;

    // Fills (non-trespass) bucketed by kind, lines accumulated per category.
    const fills: Partial<Record<OverlayKind, FillBucket>> = {};
    const lineVerts: Partial<Record<OverlayKind, number[]>> = {};
    const lineFor = (kind: OverlayKind): number[] => (lineVerts[kind] ??= []);
    const liftDiscs: Vec3[] = [];

    for (const lift of this.data.lifts) {
      this.counts.lifts += 1;
      this.addLiftLines(lift, lineFor('lifts'));
      if (lift.stops.length > 0) liftDiscs.push(...lift.stops);
      else liftDiscs.push(lift.position);
    }

    for (const zone of this.data.zones) {
      const kind: OverlayKind = isTrespassZone(zone) ? 'trespass' : zone.kind;
      this.counts[kind] += 1;
      if (zone.shape === 'sphere') appendSphereRings(zone, SPHERE_OUTLINE_SEGMENTS, lineFor(kind));
      else appendBoxEdges(zone, lineFor(kind));

      if (kind === 'trespass' || !this.fillMats[kind]) continue;
      const bucket = (fills[kind] ??= { boxes: [], spheres: [] });
      (zone.shape === 'sphere' ? bucket.spheres : bucket.boxes).push(zone);
    }

    for (const kind of OVERLAY_KINDS) {
      const verts = lineVerts[kind];
      if (verts && verts.length > 0) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        this.ownedGeometries.push(geom);
        const lines = new THREE.LineSegments(geom, this.lineMats[kind]);
        lines.frustumCulled = false;
        lines.renderOrder = 3;
        this.ownedLines.push(lines);
        this.groups[kind].add(lines);
      }
      const bucket = fills[kind];
      if (bucket) {
        const mat = this.fillMats[kind]!;
        if (bucket.boxes.length > 0) {
          this.addInstanced(kind, this.unitBox, mat, bucket.boxes, true);
        }
        if (bucket.spheres.length > 0) {
          this.addInstanced(kind, this.unitSphere, mat, bucket.spheres, true);
        }
      }
    }

    if (liftDiscs.length > 0) {
      const mesh = new THREE.InstancedMesh(this.unitDisc, this.discMat, liftDiscs.length);
      for (let i = 0; i < liftDiscs.length; i++) {
        const p = liftDiscs[i];
        scratchMatrix.makeTranslation(p.x, p.y, p.z);
        mesh.setMatrixAt(i, scratchMatrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.ownedMeshes.push(mesh);
      this.groups.lifts.add(mesh);
    }
  }

  /** One InstancedMesh holding every zone in `zones`, placed by its center, rotation and extents. */
  private addInstanced(
    kind: OverlayKind,
    unit: THREE.BufferGeometry,
    mat: THREE.Material,
    zones: ZoneSpec[],
    isBox: boolean,
  ): void {
    const mesh = new THREE.InstancedMesh(unit, mat, zones.length);
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      scratchPos.set(z.center.x, z.center.y, z.center.z);
      if (z.quat) {
        scratchQuat.set(z.quat.x, z.quat.y, z.quat.z, z.quat.w);
      } else {
        scratchQuat.identity();
      }
      if (isBox) {
        scratchScale.set(z.halfExtents.x * 2, z.halfExtents.y * 2, z.halfExtents.z * 2);
      } else {
        scratchScale.setScalar(z.radius);
      }
      scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
      mesh.setMatrixAt(i, scratchMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    this.ownedMeshes.push(mesh);
    this.groups[kind].add(mesh);
  }

  private addLiftLines(lift: LiftSpec, out: number[]): void {
    const stopYs = lift.stops.map((s) => s.y);
    let yMin = Math.min(lift.position.y, ...stopYs);
    let yMax = Math.max(lift.position.y, ...stopYs);
    if (yMax - yMin < SHAFT_MIN_HEIGHT_M) {
      const mid = (yMin + yMax) / 2;
      yMin = mid - SHAFT_MIN_HEIGHT_M / 2;
      yMax = mid + SHAFT_MIN_HEIGHT_M / 2;
    }
    out.push(lift.position.x, yMin, lift.position.z, lift.position.x, yMax, lift.position.z);
  }

  private releaseOwned(): void {
    for (const kind of OVERLAY_KINDS) this.groups[kind].clear();
    for (const mesh of this.ownedMeshes) {
      mesh.dispose();
      mesh.removeFromParent();
    }
    for (const line of this.ownedLines) line.removeFromParent();
    for (const g of this.ownedGeometries) g.dispose();
    this.ownedMeshes = [];
    this.ownedLines = [];
    this.ownedGeometries = [];
  }
}
