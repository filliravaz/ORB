import * as THREE from 'three';
import {
  getActiveSosCallsigns,
  getPilotDatalinkState,
} from '../../components/flat/telemetryHelpers';
import { getVisiblePilots, useFleetStore } from '../../store/fleetStore';
import { useReplayStore } from '../../store/replayStore';
import {
  LabelCandidateGrid,
  poiLabelScore,
} from '../../components/simple/labelDeclutter.ts';
import type { PoiType } from '../../types/assets';
import { POI_TYPE_INFO } from '../shared/poiTaxonomy.ts';
import type { CelestialLayer, PoiRecord } from './CelestialLayer';
import type {
  Float64Vec3,
  ReferenceFrameResolver,
} from './ReferenceFrameResolver';
import {
  bodyFixedToWorld,
  worldToBodyFrame,
  type BodyFixedRef,
  type FrameVec3,
} from './bodyFrame.ts';
import { isBehindSphere } from './markerPicking.ts';
import {
  assignSpreadIndices,
  isZeroCoords,
  markerKindFor,
  spreadOffset,
  surfaceForward,
} from '../shared/playerMarkers.ts';
import { ShipModelCache } from '../shared/ShipModelCache.ts';

export interface ProjectedLabel {
  id: string;
  /** Position is approximate (telemetry sent zero coordinates; anchored at a named location). */
  approximate?: boolean;
  kind: 'body' | 'poi' | 'pilot' | 'belt';
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  color: string;
  selected: boolean;
  hovered: boolean;
  /**
   * Whether the label was on screen last frame. The label layer overwrites it with what it placed
   * this frame, and it comes back on the next one so labels do not flicker.
   */
  shown: boolean;
  /** POI labels only. */
  poiType?: PoiType;
  quantumTarget?: boolean;
  hasSos?: boolean;
  crimeStat?: number;
  /** Belt labels only: true when the ring orbits a planet/moon rather than the star. */
  moonRing?: boolean;
}

/** POI labels handed to the label layer per frame; it places far fewer. */
const MAX_POI_LABEL_CANDIDATES = 200;

function poiSublabel({ data, type, gate }: PoiRecord): string {
  const { label } = POI_TYPE_INFO[type];
  if (!gate) return label;
  const state = gate === 'unknown' ? '' : ` · ${gate}`;
  const exit = data.gateTargetSystemId ? ` → ${data.gateTargetSystemId.toUpperCase()}` : '';
  return `${label}${state}${exit}`;
}

/** Belt ring must span at least this many pixels across before its label is shown. */
const BELT_LABEL_MIN_DIAMETER_PX = 160;
/** Moon rings only label when the camera is within this many ring radii of their parent. */
const MOON_RING_NEAR_RADII = 6;
/** Samples around the ring; the label anchors at the one lowest on screen. */
const BELT_ANCHOR_SAMPLES = 32;

/** Trail sample: world position at sample time, plus its body-fixed reference when on a body. */
interface TrailPoint extends Float64Vec3 {
  ref: BodyFixedRef | null;
}

interface PilotVisual {
  pilotId: string;
  callsign: string;
  shipName: string;
  speed: number;
  crimeStat: number;
  hasSos: boolean;
  group: THREE.Group;
  chevronMesh: THREE.Mesh;
  chevronMat: THREE.MeshBasicMaterial;
  crimeHalo: THREE.Mesh;
  sosRingA: THREE.Mesh;
  sosRingB: THREE.Mesh;
  trailLine: THREE.Line;
  trailGeo: THREE.BufferGeometry;
  trailBuffer: Float32Array;
  trailHistory: TrailPoint[];
  shipMesh: THREE.Mesh;
  shipRim: THREE.LineSegments;
  shipGeomRef: THREE.BufferGeometry | null;
  shipClass: string;
  locomotion: string;
  headingDeg: number | null;
  approximate: boolean;
  anchorKey: string;
  /** True when any trail point is body-fixed, so the trail must be re-uploaded as bodies spin. */
  trailHasRef: boolean;
  /** Body-fixed references for the previous and target samples (null = fixed in world space). */
  prevRef: BodyFixedRef | null;
  targetRef: BodyFixedRef | null;
  trailDirty: boolean;
  lastTrailCamX: number;
  lastTrailCamY: number;
  lastTrailCamZ: number;
  lastTrailCount: number;
  lastTrailHeadX: number;
  lastTrailHeadY: number;
  lastTrailHeadZ: number;
  prevPos: Float64Vec3;
  targetPos: Float64Vec3;
  /** Interpolated position without the spread of approximate markers. */
  pathPos: Float64Vec3;
  renderPos: Float64Vec3;
  hasPosition: boolean;
  lastSampleServerTs: number;
  interpStartMs: number;
  interpDurationMs: number;
  aimDir: THREE.Vector3;
}

const MAX_TRAIL_POINTS = 36;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export class FleetStarmapLayer {
  public readonly root = new THREE.Group();

  private visuals = new Map<string, PilotVisual>();
  private resolver: ReferenceFrameResolver;
  private trailsVisible = true;
  private readonly shipModels = new ShipModelCache();
  private readonly emptyGeo = new THREE.BufferGeometry();
  private spreadDirty = true;
  private spreadIndex = new Map<string, number>();
  private readonly poleAxis = { x: 0, y: 1, z: 0 };
  private readonly fwdScratch = { x: 0, y: 0, z: 0 };
  private spinSource: ((bodyId: string) => number) | null = null;
  private readonly scratchPrev: FrameVec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchTarget: FrameVec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchTrail: FrameVec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchLocal: FrameVec3 = { x: 0, y: 0, z: 0 };

  // Shared tactical geometries
  private chevronGeo = new THREE.ConeGeometry(0.55, 1.8, 4);
  private crimeHaloGeo = new THREE.TorusGeometry(1.45, 0.1, 8, 28);
  private sosRingGeo = new THREE.RingGeometry(1.1, 1.38, 32);

  // Scratch vectors to avoid per-frame allocations
  private tmpQuat = new THREE.Quaternion();
  private tmpDir = new THREE.Vector3();
  private tmpProj = new THREE.Vector3();
  private readonly beltCenter = new THREE.Vector3();
  private readonly beltSample = { x: 0, y: 0, z: 0 };
  private readonly viewScratch = { x: 0, y: 0, z: 0 };
  private tmpScreen = { x: 0, y: 0 };

  // Per-frame reuse: active pilot ids, SOS senders (recomputed only when alerts change), label colors
  private readonly activeIds = new Set<string>();
  private sosAlertsRef: unknown = null;
  private sosSenders: Set<string> = new Set();

  // Label selection: last frame's labels carry back which of them were placed
  private lastLabels: ProjectedLabel[] = [];
  private readonly shownLabelIds = new Set<string>();
  private readonly poiCandidates = new LabelCandidateGrid<PoiRecord>(MAX_POI_LABEL_CANDIDATES);

  constructor(resolver: ReferenceFrameResolver) {
    this.resolver = resolver;
    this.root.name = 'FleetStarmapLayer';
    this.crimeHaloGeo.rotateX(Math.PI / 2);
    this.sosRingGeo.rotateX(-Math.PI / 2);
  }

  public setTrailsVisible(visible: boolean): void {
    this.trailsVisible = visible;
    for (const v of this.visuals.values()) {
      v.trailLine.visible = visible && v.hasPosition && v.trailHistory.length >= 2;
    }
  }

  public update(
    cameraOrigin: Float64Vec3,
    worldScale: number,
    elapsedSec: number,
    nowPerfMs: number,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
  ): void {
    const fleetState = useFleetStore.getState();
    const pilots = getVisiblePilots(fleetState);
    const { alerts } = fleetState;

    // Set of callsigns with active SOS alerts; the store replaces `alerts` immutably, so memoize by reference
    if (alerts !== this.sosAlertsRef) {
      this.sosAlertsRef = alerts;
      this.sosSenders = getActiveSosCallsigns(alerts);
    }
    const sosSenders = this.sosSenders;

    const activeIds = this.activeIds;
    activeIds.clear();

    if (this.spreadDirty) {
      this.spreadDirty = false;
      const entries: Array<{ id: string; anchorKey: string }> = [];
      for (const v of this.visuals.values()) {
        if (v.approximate && v.hasPosition) entries.push({ id: v.pilotId, anchorKey: v.anchorKey });
      }
      this.spreadIndex = assignSpreadIndices(entries);
    }

    const isLive = useReplayStore.getState().mode === 'live';
    // Frozen while our own link is down, so pilots do not vanish for our outage.
    const wallNowMs = useFleetStore.getState().linkDownAtMs ?? Date.now();

    for (const pilotId in pilots) {
      const pilot = pilots[pilotId];
      if (!pilot) continue;
      if (isLive) {
        if (getPilotDatalinkState(pilot, wallNowMs) === 'expired') continue;
      } else if (pilot.disconnectedAtMs != null) {
        continue;
      }
      activeIds.add(pilotId);

      let visual = this.visuals.get(pilotId);
      if (!visual) {
        visual = this.createPilotVisual(pilotId, pilot.callsign);
        this.spreadDirty = true;
        this.visuals.set(pilotId, visual);
      }

      visual.callsign = pilot.callsign;
      visual.shipName = pilot.status?.shipName || '';
      visual.crimeStat = pilot.status?.crimeStat ?? 0;
      visual.speed = pilot.position?.speed ?? 0;
      visual.hasSos = sosSenders.has(pilot.callsign.trim().toLowerCase());
      visual.chevronMesh.userData.name = pilot.callsign;
      visual.shipClass = pilot.status?.shipClass ?? '';
      visual.locomotion = pilot.status?.locomotion ?? '';

      // Consume latest telemetry sample from positionHistory ring buffer
      const history = pilot.positionHistory;
      const latestSample =
        history.length > 0 ? history[history.length - 1] : null;
      const rawPos = latestSample?.position ?? pilot.position;
      const statusLoc = pilot.status?.location?.trim() || '';
      const latestPos =
        rawPos && rawPos.coords
          ? rawPos.referenceFrame?.trim()
            ? rawPos
            : statusLoc
              ? { ...rawPos, referenceFrame: statusLoc }
              : rawPos
          : statusLoc
            ? {
                callsign: pilot.callsign,
                coords: { x: 0, y: 0, z: 0 },
                referenceFrame: statusLoc,
                aimDirection: null,
                altitude: 0,
                radarAltitude: 0,
                speed: 0,
                isLanded: false,
              }
            : null;
      const latestTs = latestSample?.ts ?? pilot.lastSeenMs;

      if (latestPos && latestPos.coords) {
        if (!visual.hasPosition || latestTs !== visual.lastSampleServerTs) {
          const resolved = this.resolver.resolve(latestPos);
          if (resolved && (resolved.isMapped || !isZeroCoords(latestPos.coords))) {
            const approximate = isZeroCoords(latestPos.coords);
            const anchorKey = `${resolved.parentBodyId ?? ''}|${resolved.resolvedFrame}`;
            // An approximate marker sits on its anchor: gliding to the next one would be made up.
            const reanchored =
              approximate !== visual.approximate ||
              (approximate && anchorKey !== visual.anchorKey);
            visual.approximate = approximate;
            visual.anchorKey = anchorKey;
            visual.headingDeg = latestPos.aimDirection ? latestPos.aimDirection.headingDeg : null;
            this.spreadDirty = true;
            const jumped =
              visual.hasPosition &&
              (reanchored ||
                latestTs < visual.lastSampleServerTs ||
                latestTs - visual.lastSampleServerTs > 5000);
            if (!visual.hasPosition || jumped) {
              visual.prevPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.targetPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.pathPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.hasPosition = true;
              visual.interpStartMs = nowPerfMs;
              visual.interpDurationMs = 0;
              visual.trailHistory = [
                { x: resolved.x, y: resolved.y, z: resolved.z, ref: resolved.bodyFixed ?? null },
              ];
              visual.trailHasRef = resolved.bodyFixed != null;
              visual.prevRef = resolved.bodyFixed ?? null;
              visual.targetRef = resolved.bodyFixed ?? null;
              visual.trailDirty = true;
            } else {
              const dtServer = latestTs - visual.lastSampleServerTs;
              visual.prevPos = { ...visual.pathPos };
              visual.prevRef = this.referenceAtWorld(visual.targetRef, visual.pathPos);
              visual.targetPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.targetRef = resolved.bodyFixed ?? null;
              visual.interpDurationMs = Math.min(Math.max(dtServer, 120), 600);
              visual.interpStartMs = nowPerfMs;

              const lastTrail = visual.trailHistory[visual.trailHistory.length - 1];
              const moved = lastTrail
                ? Math.hypot(
                    resolved.x - lastTrail.x,
                    resolved.y - lastTrail.y,
                    resolved.z - lastTrail.z,
                  )
                : Infinity;
              if (moved > 25) {
                visual.trailHistory.push({ x: resolved.x, y: resolved.y, z: resolved.z, ref: resolved.bodyFixed ?? null });
                if (resolved.bodyFixed) visual.trailHasRef = true;
                if (visual.trailHistory.length > MAX_TRAIL_POINTS) {
                  visual.trailHistory.shift();
                  visual.trailHasRef = visual.trailHistory.some((pt) => pt.ref != null);
                }
                visual.trailDirty = true;
              }
            }

            visual.lastSampleServerTs = latestTs;

            // Aim direction from telemetry or velocity vector fallback
            if (latestPos.aimDirection) {
              const ax = latestPos.aimDirection.x;
              const ay = latestPos.aimDirection.y;
              const az = latestPos.aimDirection.z;
              const aLen = Math.hypot(ax, ay, az);
              if (aLen > 0.0001) {
                // Game axes are Z-up, the scene is Y-up
                visual.aimDir.set(ax / aLen, az / aLen, -ay / aLen);
              }
            } else {
              const vx = visual.targetPos.x - visual.prevPos.x;
              const vy = visual.targetPos.y - visual.prevPos.y;
              const vz = visual.targetPos.z - visual.prevPos.z;
              const vLen = Math.hypot(vx, vy, vz);
              if (vLen > 1) {
                visual.aimDir.set(vx / vLen, vy / vLen, vz / vLen);
              }
            }
          } else {
            visual.hasPosition = false;
            visual.lastSampleServerTs = latestTs;
            this.spreadDirty = true;
          }
        }
      }

      if (!visual.hasPosition) {
        visual.group.visible = false;
        visual.trailLine.visible = false;
        continue;
      }

      // Smooth 5 Hz -> 60 FPS interpolation
      const rawT =
        visual.interpDurationMs > 0
          ? (nowPerfMs - visual.interpStartMs) / visual.interpDurationMs
          : 1;
      const t = Math.max(0, Math.min(rawT, 1.15));
      const prevW = this.sampleWorld(visual.prevPos, visual.prevRef, this.scratchPrev);
      const targW = this.sampleWorld(visual.targetPos, visual.targetRef, this.scratchTarget);
      visual.pathPos.x = prevW.x + (targW.x - prevW.x) * t;
      visual.pathPos.y = prevW.y + (targW.y - prevW.y) * t;
      visual.pathPos.z = prevW.z + (targW.z - prevW.z) * t;
      visual.renderPos.x = visual.pathPos.x;
      visual.renderPos.y = visual.pathPos.y;
      visual.renderPos.z = visual.pathPos.z;

      // Approximate players sharing an anchor are spread out tangentially (body spin frame).
      if (visual.approximate) {
        const idx = this.spreadIndex.get(pilotId) ?? 0;
        if (idx > 0) {
          const ddx = visual.renderPos.x - cameraOrigin.x;
          const ddy = visual.renderPos.y - cameraOrigin.y;
          const ddz = visual.renderPos.z - cameraOrigin.z;
          const spacing = Math.max(Math.hypot(ddx, ddy, ddz) * 0.02, 500);
          const off = spreadOffset(idx, spacing);
          if (visual.targetRef) {
            const a = this.spinOf(visual.targetRef.bodyId);
            const c = Math.cos(a);
            const sn = Math.sin(a);
            // Tangent offset in the scene x/z plane, rotated by the body's spin
            visual.renderPos.x += off.x * c + off.y * sn;
            visual.renderPos.z += -off.x * sn + off.y * c;
          } else {
            visual.renderPos.x += off.x;
            visual.renderPos.z += off.y;
          }
        }
      }

      // Position relative to Float64 floating camera origin
      const dx = visual.renderPos.x - cameraOrigin.x;
      const dy = visual.renderPos.y - cameraOrigin.y;
      const dz = visual.renderPos.z - cameraOrigin.z;
      const distMeters = Math.hypot(dx, dy, dz);

      visual.group.visible = true;
      visual.group.position.set(
        dx * worldScale,
        dy * worldScale,
        dz * worldScale,
      );

      const isSelected = selectedKind === 'pilot' && selectedId === pilotId;
      const markerScale = Math.max(
        distMeters * worldScale * (isSelected ? 0.015 : 0.011),
        0.024,
      );
      visual.group.scale.setScalar(markerScale);

      // Color coding: SOS / CrimeStat crimson, selected amber, normal cyan
      if (visual.hasSos || visual.crimeStat > 0) {
        visual.chevronMat.color.setHex(0xef4444);
      } else if (isSelected) {
        visual.chevronMat.color.setHex(0xf59e0b);
      } else {
        visual.chevronMat.color.setHex(0x38bdf8);
      }

      // Marker kind: ship model when seated in a known class (lazy), otherwise the arrow
      const kind = markerKindFor(visual.locomotion, visual.shipClass);
      const asset = kind === 'ship' ? this.shipModels.getOrRequest(visual.shipClass) : null;
      if (asset) {
        if (visual.shipGeomRef !== asset.geometry) {
          visual.shipMesh.geometry = asset.geometry;
          visual.shipRim.geometry = asset.edges;
          visual.shipGeomRef = asset.geometry;
        }
        visual.shipMesh.material = this.shipModels.material(visual.chevronMat.color.getHex());
        visual.shipMesh.visible = true;
        visual.chevronMesh.visible = false;
      } else {
        visual.shipMesh.visible = false;
        visual.chevronMesh.visible = true;
      }

      // Orient along the surface heading (on a body) or the aim direction
      const useHeading = visual.headingDeg !== null && visual.targetRef !== null;
      if (useHeading && visual.targetRef) {
        const c = visual.targetRef.center;
        const up = {
          x: visual.renderPos.x - c.x,
          y: visual.renderPos.y - c.y,
          z: visual.renderPos.z - c.z,
        };
        surfaceForward(up, this.poleAxis, visual.headingDeg ?? 0, this.fwdScratch);
        this.tmpDir.set(this.fwdScratch.x, this.fwdScratch.y, this.fwdScratch.z);
      } else {
        this.tmpDir.copy(visual.aimDir).normalize();
      }
      if (this.tmpDir.lengthSq() > 0.01) {
        this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);
        visual.chevronMesh.quaternion.copy(this.tmpQuat);
        visual.shipMesh.quaternion.copy(this.tmpQuat);
      }

      // Crimestat halo
      visual.crimeHalo.visible = visual.crimeStat > 0;
      if (visual.crimeHalo.visible) {
        visual.crimeHalo.rotation.z = elapsedSec * 1.4;
      }

      // Animated pulsing SOS rings
      if (visual.hasSos) {
        visual.sosRingA.visible = true;
        visual.sosRingB.visible = true;
        const phaseA = (elapsedSec * 1.1) % 1;
        const phaseB = (elapsedSec * 1.1 + 0.5) % 1;
        visual.sosRingA.scale.setScalar(1.0 + phaseA * 3.8);
        (visual.sosRingA.material as THREE.MeshBasicMaterial).opacity =
          (1 - phaseA) * 0.85;
        visual.sosRingB.scale.setScalar(1.0 + phaseB * 3.8);
        (visual.sosRingB.material as THREE.MeshBasicMaterial).opacity =
          (1 - phaseB) * 0.85;
      } else {
        visual.sosRingA.visible = false;
        visual.sosRingB.visible = false;
      }

      // Flight trail updated relative to cameraOrigin
      const showTrail = this.trailsVisible && visual.trailHistory.length >= 2;
      visual.trailLine.visible = showTrail;
      if (showTrail) {
        const count = visual.trailHistory.length;
        const headX = dx * worldScale;
        const headY = dy * worldScale;
        const headZ = dz * worldScale;
        const needsUpload =
          visual.trailDirty ||
          visual.trailHasRef ||
          count !== visual.lastTrailCount ||
          cameraOrigin.x !== visual.lastTrailCamX ||
          cameraOrigin.y !== visual.lastTrailCamY ||
          cameraOrigin.z !== visual.lastTrailCamZ ||
          headX !== visual.lastTrailHeadX ||
          headY !== visual.lastTrailHeadY ||
          headZ !== visual.lastTrailHeadZ;
        if (needsUpload) {
          const buf = visual.trailBuffer;
          for (let i = 0; i < count; i++) {
            const pt = visual.trailHistory[i];
            const pw = this.sampleWorld(pt, pt.ref, this.scratchTrail);
            buf[i * 3] = (pw.x - cameraOrigin.x) * worldScale;
            buf[i * 3 + 1] = (pw.y - cameraOrigin.y) * worldScale;
            buf[i * 3 + 2] = (pw.z - cameraOrigin.z) * worldScale;
          }
          // Append live interpolated head
          buf[count * 3] = headX;
          buf[count * 3 + 1] = headY;
          buf[count * 3 + 2] = headZ;

          const posAttr = visual.trailGeo.getAttribute(
            'position',
          ) as THREE.BufferAttribute;
          posAttr.needsUpdate = true;
          visual.trailGeo.setDrawRange(0, count + 1);

          visual.trailDirty = false;
          visual.lastTrailCount = count;
          visual.lastTrailCamX = cameraOrigin.x;
          visual.lastTrailCamY = cameraOrigin.y;
          visual.lastTrailCamZ = cameraOrigin.z;
          visual.lastTrailHeadX = headX;
          visual.lastTrailHeadY = headY;
          visual.lastTrailHeadZ = headZ;
        }
      }
    }

    // Remove visuals for pilots who went offline
    for (const visual of this.visuals.values()) {
      if (!activeIds.has(visual.pilotId)) {
        this.disposePilotVisual(visual);
        this.visuals.delete(visual.pilotId);
      }
    }
  }

  public projectLabels(
    camera: THREE.PerspectiveCamera,
    viewportWidth: number,
    viewportHeight: number,
    cameraOrigin: Float64Vec3,
    worldScale: number,
    celestialLayer: CelestialLayer,
    showLabels: boolean,
    showPois: boolean,
    selectedKind: 'body' | 'poi' | 'pilot' | null,
    selectedId: string | null,
    hovered: { kind: string; id: string } | null,
  ): ProjectedLabel[] {
    const shownIds = this.shownLabelIds;
    shownIds.clear();
    for (const label of this.lastLabels) if (label.shown) shownIds.add(label.id);
    this.lastLabels = [];

    if (!showLabels || viewportWidth <= 0 || viewportHeight <= 0) {
      return [];
    }

    const labels: ProjectedLabel[] = [];
    this.lastLabels = labels;
    const isHovered = (kind: ProjectedLabel['kind'], id: string) =>
      hovered !== null && hovered.kind === kind && hovered.id === id;
    const margin = 64;

    const projectPoint = (worldPos: Float64Vec3): boolean => {
      this.viewScratch.x = (worldPos.x - cameraOrigin.x) * worldScale;
      this.viewScratch.y = (worldPos.y - cameraOrigin.y) * worldScale;
      this.viewScratch.z = (worldPos.z - cameraOrigin.z) * worldScale;
      return this.projectView(this.viewScratch, camera, viewportWidth, viewportHeight, margin);
    };

    for (const rec of celestialLayer.getAllBodies()) {
      if (!projectPoint(rec.worldPos)) continue;
      labels.push({
        id: rec.data.id,
        kind: 'body',
        label: rec.data.name,
        sublabel: rec.data.kind.toUpperCase(),
        x: this.tmpScreen.x,
        y: this.tmpScreen.y,
        color: rec.data.kind === 'star' ? '#fbbf24' : '#94a3b8',
        selected: selectedKind === 'body' && selectedId === rec.data.id,
        hovered: isHovered('body', rec.data.id),
        shown: shownIds.has(rec.data.id),
      });
    }

    // Asteroid belts / moon rings: screen-space labels anchored at the lowest visible ring point.
    if (celestialLayer.areOrbitsVisible() && viewportHeight > 0) {
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const pxPerUnit = viewportHeight / (2 * Math.tan(fovRad / 2));
      for (const belt of celestialLayer.getBelts()) {
        const ringR = belt.outerRadiusM;
        if (!(ringR > 0)) continue;
        const centerScene = this.beltCenter.set(
          (belt.worldPos.x - cameraOrigin.x) * worldScale,
          (belt.worldPos.y - cameraOrigin.y) * worldScale,
          (belt.worldPos.z - cameraOrigin.z) * worldScale,
        );
        const dist = camera.position.distanceTo(centerScene);
        if (!(dist > 0)) continue;
        const diameterPx = (2 * ringR * worldScale * pxPerUnit) / dist;
        if (diameterPx < BELT_LABEL_MIN_DIAMETER_PX) continue;

        const parentRec = belt.parentId ? celestialLayer.getBodyRecord(belt.parentId) : undefined;
        const moonRing = parentRec !== undefined && parentRec.data.kind !== 'star';
        if (moonRing && dist > ringR * worldScale * MOON_RING_NEAR_RADII) continue;

        // Anchor: the in-view ring sample lowest on screen (largest sy).
        let bestX = 0;
        let bestY = -Infinity;
        let found = false;
        for (let k = 0; k < BELT_ANCHOR_SAMPLES; k++) {
          const a = (k / BELT_ANCHOR_SAMPLES) * Math.PI * 2;
          const sample = this.beltSample;
          sample.x = belt.worldPos.x + Math.cos(a) * ringR;
          sample.y = belt.worldPos.y;
          sample.z = belt.worldPos.z + Math.sin(a) * ringR;
          if (!projectPoint(sample)) continue;
          if (this.tmpScreen.y > bestY) {
            bestY = this.tmpScreen.y;
            bestX = this.tmpScreen.x;
            found = true;
          }
        }
        if (!found) continue;

        labels.push({
          id: `belt:${belt.id}`,
          kind: 'belt',
          label: belt.name.toUpperCase(),
          sublabel: moonRing ? 'MOON RING' : 'BELT',
          x: bestX,
          y: bestY,
          color: '#cbd5e1',
          selected: false,
          hovered: false,
          shown: shownIds.has(`belt:${belt.id}`),
          moonRing,
        });
      }
    }

    if (showPois) {
      // Thousands of POIs can be visible: score them all, build labels only for the best ones.
      const candidates = this.poiCandidates;
      candidates.begin(viewportWidth, viewportHeight, margin);
      // Bodies of a few pixels hide nothing worth testing for.
      const occluders = celestialLayer
        .getOccluders()
        .filter((s) => s.radius > 0.01 * Math.hypot(s.x, s.y, s.z));
      for (const poi of celestialLayer.getVisiblePois()) {
        if (!this.projectView(poi.view, camera, viewportWidth, viewportHeight, margin)) continue;
        const { id, quantumTarget } = poi.data;
        const isSelected = selectedKind === 'poi' && selectedId === id;
        // The selected place keeps its label behind a planet, to show which way it is.
        if (!isSelected && occluders.some((s) => isBehindSphere(poi.view, s))) continue;
        const score = poiLabelScore(
          poi.type,
          quantumTarget === true,
          isSelected,
          isHovered('poi', id),
          shownIds.has(id),
        );
        candidates.add(poi, this.tmpScreen.x, this.tmpScreen.y, score);
      }
      for (const { item: poi, x, y } of candidates.best()) {
        const { id, name, quantumTarget } = poi.data;
        labels.push({
          id,
          kind: 'poi',
          label: name,
          sublabel: poiSublabel(poi),
          x,
          y,
          color: poi.cssColor,
          selected: selectedKind === 'poi' && selectedId === id,
          hovered: isHovered('poi', id),
          shown: shownIds.has(id),
          poiType: poi.type,
          quantumTarget,
        });
      }
    }

    for (const visual of this.visuals.values()) {
      if (!visual.hasPosition) continue;
      if (!projectPoint(visual.renderPos)) continue;
      const isSelected =
        selectedKind === 'pilot' && selectedId === visual.pilotId;
      labels.push({
        id: visual.pilotId,
        kind: 'pilot',
        label: visual.callsign,
        sublabel: visual.shipName
          ? `${visual.shipName} · ${Math.round(visual.speed)} m/s`
          : `${Math.round(visual.speed)} m/s`,
        approximate: visual.approximate,
        x: this.tmpScreen.x,
        y: this.tmpScreen.y,
        color:
          visual.hasSos || visual.crimeStat > 0
            ? '#ef4444'
            : isSelected
              ? '#f59e0b'
              : '#38bdf8',
        selected: isSelected,
        hovered: isHovered('pilot', visual.pilotId),
        shown: shownIds.has(visual.pilotId),
        hasSos: visual.hasSos,
        crimeStat: visual.crimeStat,
      });
    }

    return labels;
  }

  /** Projects a camera-relative point to pixels in `tmpScreen`; false when off screen. */
  private projectView(
    view: { x: number; y: number; z: number },
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
    margin: number,
  ): boolean {
    const p = this.tmpProj.set(view.x, view.y, view.z).project(camera);
    if (p.z < -1 || p.z > 1) return false;
    const sx = (p.x * 0.5 + 0.5) * width;
    const sy = (-p.y * 0.5 + 0.5) * height;
    if (sx < -margin || sx > width + margin || sy < -margin || sy > height + margin) return false;
    this.tmpScreen.x = sx;
    this.tmpScreen.y = sy;
    return true;
  }

  /** Supplies the current spin angle (radians) of a body id; used to place body-fixed pilots. */
  public setSpinSource(source: (bodyId: string) => number): void {
    this.spinSource = source;
  }

  private spinOf(bodyId: string): number {
    return this.spinSource ? this.spinSource(bodyId) : 0;
  }

  /** World position of a sample: body-fixed samples follow the body's current spin. */
  private sampleWorld(p: Float64Vec3, ref: BodyFixedRef | null, out: FrameVec3): FrameVec3 {
    if (!ref) {
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
      return out;
    }
    return bodyFixedToWorld(ref, this.spinOf(ref.bodyId), out);
  }

  /** Body-fixed reference for a world position, using the body the target sample is anchored to. */
  private referenceAtWorld(ref: BodyFixedRef | null, world: Float64Vec3): BodyFixedRef | null {
    if (!ref) return null;
    const angle = this.spinOf(ref.bodyId);
    const w = worldToBodyFrame(world, ref.center, angle, this.scratchLocal);
    return {
      bodyId: ref.bodyId,
      center: { ...ref.center },
      local: {
        x: w.x - ref.center.x,
        y: w.y - ref.center.y,
        z: w.z - ref.center.z,
      },
    };
  }

  public getPilotWorldPosition(pilotId: string): Float64Vec3 | null {
    const visual = this.visuals.get(pilotId);
    if (!visual || !visual.hasPosition) return null;
    return { ...visual.renderPos };
  }

  public getPickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const v of this.visuals.values()) {
      if (v.hasPosition && v.group.visible) {
        out.push(v.chevronMesh);
      }
    }
    return out;
  }

  private createPilotVisual(pilotId: string, callsign: string): PilotVisual {
    const group = new THREE.Group();
    group.name = `pilot:${pilotId}`;
    group.visible = false;

    const chevronMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
    });
    const chevronMesh = new THREE.Mesh(this.chevronGeo, chevronMat);
    chevronMesh.userData = { kind: 'pilot', id: pilotId, name: callsign };
    group.add(chevronMesh);

    const shipMesh = new THREE.Mesh(this.emptyGeo, this.shipModels.material(0x38bdf8));
    shipMesh.visible = false;
    shipMesh.userData = { kind: 'pilot', id: pilotId, name: callsign };
    const shipRim = new THREE.LineSegments(this.emptyGeo, this.shipModels.rim);
    shipMesh.add(shipRim);
    group.add(shipMesh);

    const crimeMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const crimeHalo = new THREE.Mesh(this.crimeHaloGeo, crimeMat);
    crimeHalo.visible = false;
    group.add(crimeHalo);

    const sosMatA = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });
    const sosRingA = new THREE.Mesh(this.sosRingGeo, sosMatA);
    sosRingA.visible = false;
    group.add(sosRingA);

    const sosMatB = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });
    const sosRingB = new THREE.Mesh(this.sosRingGeo, sosMatB);
    sosRingB.visible = false;
    group.add(sosRingB);

    const trailBuffer = new Float32Array((MAX_TRAIL_POINTS + 1) * 3);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailBuffer, 3));
    trailGeo.setDrawRange(0, 0);
    const trailMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.frustumCulled = false;
    trailLine.visible = false;

    this.root.add(group);
    this.root.add(trailLine);

    return {
      pilotId,
      callsign,
      shipName: '',
      speed: 0,
      crimeStat: 0,
      hasSos: false,
      group,
      chevronMesh,
      chevronMat,
      crimeHalo,
      sosRingA,
      sosRingB,
      trailLine,
      trailGeo,
      trailBuffer,
      trailHistory: [],
      shipMesh,
      shipRim,
      shipGeomRef: null,
      shipClass: '',
      locomotion: '',
      headingDeg: null,
      approximate: false,
      anchorKey: '',
      trailHasRef: false,
      prevRef: null,
      targetRef: null,
      trailDirty: true,
      lastTrailCamX: NaN,
      lastTrailCamY: NaN,
      lastTrailCamZ: NaN,
      lastTrailCount: -1,
      lastTrailHeadX: NaN,
      lastTrailHeadY: NaN,
      lastTrailHeadZ: NaN,
      prevPos: { x: 0, y: 0, z: 0 },
      targetPos: { x: 0, y: 0, z: 0 },
      pathPos: { x: 0, y: 0, z: 0 },
      renderPos: { x: 0, y: 0, z: 0 },
      hasPosition: false,
      lastSampleServerTs: 0,
      interpStartMs: 0,
      interpDurationMs: 200,
      aimDir: new THREE.Vector3(0, 1, 0),
    };
  }

  private disposePilotVisual(visual: PilotVisual): void {
    this.spreadDirty = true;
    // Ship geometry, rim and colour materials are shared through ShipModelCache: not disposed here.
    visual.shipMesh.geometry = this.emptyGeo;
    visual.shipRim.geometry = this.emptyGeo;
    visual.chevronMat.dispose();
    (visual.crimeHalo.material as THREE.Material).dispose();
    (visual.sosRingA.material as THREE.Material).dispose();
    (visual.sosRingB.material as THREE.Material).dispose();
    visual.trailGeo.dispose();
    (visual.trailLine.material as THREE.Material).dispose();
    this.root.remove(visual.group);
    this.root.remove(visual.trailLine);
  }

  /** Drops all markers: their positions and trails belong to the system that was shown. */
  public reset(): void {
    for (const visual of this.visuals.values()) {
      this.disposePilotVisual(visual);
    }
    this.visuals.clear();
  }

  public dispose(): void {
    this.reset();
    this.shipModels.dispose();
    this.emptyGeo.dispose();
    this.chevronGeo.dispose();
    this.crimeHaloGeo.dispose();
    this.sosRingGeo.dispose();
  }
}
