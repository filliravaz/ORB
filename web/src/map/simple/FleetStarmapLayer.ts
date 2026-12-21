import * as THREE from 'three';
import { getActiveSosCallsigns } from '../../components/flat/telemetryHelpers';
import { useFleetStore } from '../../store/fleetStore';
import type { CelestialLayer } from './CelestialLayer';
import type {
  Float64Vec3,
  ReferenceFrameResolver,
} from './ReferenceFrameResolver';

export interface ProjectedLabel {
  id: string;
  kind: 'body' | 'poi' | 'pilot';
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  color: string;
  selected: boolean;
  hasSos?: boolean;
  crimeStat?: number;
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
  trailHistory: Float64Vec3[];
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

  // Shared tactical geometries
  private chevronGeo = new THREE.ConeGeometry(0.55, 1.8, 4);
  private crimeHaloGeo = new THREE.TorusGeometry(1.45, 0.1, 8, 28);
  private sosRingGeo = new THREE.RingGeometry(1.1, 1.38, 32);

  // Scratch vectors to avoid per-frame allocations
  private tmpQuat = new THREE.Quaternion();
  private tmpDir = new THREE.Vector3();
  private tmpProj = new THREE.Vector3();
  private tmpScreen = { x: 0, y: 0 };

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
    const { pilots, alerts } = useFleetStore.getState();

    // Build set of callsigns with active SOS alerts
    const sosSenders = getActiveSosCallsigns(alerts);

    const activeIds = new Set<string>();

    for (const pilotId of Object.keys(pilots)) {
      const pilot = pilots[pilotId];
      if (!pilot) continue;
      activeIds.add(pilotId);

      let visual = this.visuals.get(pilotId);
      if (!visual) {
        visual = this.createPilotVisual(pilotId, pilot.callsign);
        this.visuals.set(pilotId, visual);
      }

      visual.callsign = pilot.callsign;
      visual.shipName = pilot.status?.shipName || '';
      visual.crimeStat = pilot.status?.crimeStat ?? 0;
      visual.speed = pilot.position?.speed ?? 0;
      visual.hasSos = sosSenders.has(pilot.callsign.trim().toLowerCase());
      visual.chevronMesh.userData.name = pilot.callsign;

      // Consume latest telemetry sample from positionHistory ring buffer
      const history = pilot.positionHistory;
      const latestSample =
        history.length > 0 ? history[history.length - 1] : null;
      const latestPos = latestSample?.position ?? pilot.position;
      const latestTs = latestSample?.ts ?? pilot.lastSeenMs;

      if (latestPos && latestPos.coords) {
        if (!visual.hasPosition || latestTs !== visual.lastSampleServerTs) {
          const resolved = this.resolver.resolve(latestPos);
          if (resolved) {
            const jumped =
              visual.hasPosition &&
              (latestTs < visual.lastSampleServerTs ||
                latestTs - visual.lastSampleServerTs > 5000);
            if (!visual.hasPosition || jumped) {
              visual.prevPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.targetPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.renderPos = { x: resolved.x, y: resolved.y, z: resolved.z };
              visual.hasPosition = true;
              visual.interpStartMs = nowPerfMs;
              visual.interpDurationMs = 0;
              visual.trailHistory = [{ x: resolved.x, y: resolved.y, z: resolved.z }];
              visual.trailDirty = true;
            } else {
              const dtServer = latestTs - visual.lastSampleServerTs;
              visual.prevPos = { ...visual.renderPos };
              visual.targetPos = { x: resolved.x, y: resolved.y, z: resolved.z };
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
                visual.trailHistory.push({
                  x: resolved.x,
                  y: resolved.y,
                  z: resolved.z,
                });
                if (visual.trailHistory.length > MAX_TRAIL_POINTS) {
                  visual.trailHistory.shift();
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
                visual.aimDir.set(ax / aLen, ay / aLen, az / aLen);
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
      visual.renderPos.x =
        visual.prevPos.x + (visual.targetPos.x - visual.prevPos.x) * t;
      visual.renderPos.y =
        visual.prevPos.y + (visual.targetPos.y - visual.prevPos.y) * t;
      visual.renderPos.z =
        visual.prevPos.z + (visual.targetPos.z - visual.prevPos.z) * t;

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

      // Orient chevron along aim direction
      this.tmpDir.copy(visual.aimDir).normalize();
      if (this.tmpDir.lengthSq() > 0.01) {
        this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);
        visual.chevronMesh.quaternion.copy(this.tmpQuat);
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
            buf[i * 3] = (pt.x - cameraOrigin.x) * worldScale;
            buf[i * 3 + 1] = (pt.y - cameraOrigin.y) * worldScale;
            buf[i * 3 + 2] = (pt.z - cameraOrigin.z) * worldScale;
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
    for (const [pilotId, visual] of this.visuals.entries()) {
      if (!activeIds.has(pilotId)) {
        this.disposePilotVisual(visual);
        this.visuals.delete(pilotId);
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
  ): ProjectedLabel[] {
    if (!showLabels || viewportWidth <= 0 || viewportHeight <= 0) {
      return [];
    }

    const labels: ProjectedLabel[] = [];
    const margin = 64;

    const projectPoint = (worldPos: Float64Vec3): boolean => {
      this.tmpProj.set(
        (worldPos.x - cameraOrigin.x) * worldScale,
        (worldPos.y - cameraOrigin.y) * worldScale,
        (worldPos.z - cameraOrigin.z) * worldScale,
      );
      this.tmpProj.project(camera);
      if (this.tmpProj.z < -1 || this.tmpProj.z > 1) return false;
      const sx = (this.tmpProj.x * 0.5 + 0.5) * viewportWidth;
      const sy = (-this.tmpProj.y * 0.5 + 0.5) * viewportHeight;
      if (
        sx < -margin ||
        sx > viewportWidth + margin ||
        sy < -margin ||
        sy > viewportHeight + margin
      ) {
        return false;
      }
      this.tmpScreen.x = sx;
      this.tmpScreen.y = sy;
      return true;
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
      });
    }

    if (showPois) {
      for (const poi of celestialLayer.getAllPois()) {
        if (!poi.visibleNow) continue;
        if (!projectPoint(poi.worldPos)) continue;
        labels.push({
          id: poi.data.id,
          kind: 'poi',
          label: poi.data.name,
          sublabel: poi.data.category,
          x: this.tmpScreen.x,
          y: this.tmpScreen.y,
          color: `#${poi.color.getHexString()}`,
          selected: selectedKind === 'poi' && selectedId === poi.data.id,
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
        x: this.tmpScreen.x,
        y: this.tmpScreen.y,
        color:
          visual.hasSos || visual.crimeStat > 0
            ? '#ef4444'
            : isSelected
              ? '#f59e0b'
              : '#38bdf8',
        selected: isSelected,
        hasSos: visual.hasSos,
        crimeStat: visual.crimeStat,
      });
    }

    return labels;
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
      renderPos: { x: 0, y: 0, z: 0 },
      hasPosition: false,
      lastSampleServerTs: 0,
      interpStartMs: 0,
      interpDurationMs: 200,
      aimDir: new THREE.Vector3(0, 1, 0),
    };
  }

  private disposePilotVisual(visual: PilotVisual): void {
    visual.chevronMat.dispose();
    (visual.crimeHalo.material as THREE.Material).dispose();
    (visual.sosRingA.material as THREE.Material).dispose();
    (visual.sosRingB.material as THREE.Material).dispose();
    visual.trailGeo.dispose();
    (visual.trailLine.material as THREE.Material).dispose();
    this.root.remove(visual.group);
    this.root.remove(visual.trailLine);
  }

  public dispose(): void {
    for (const visual of this.visuals.values()) {
      this.disposePilotVisual(visual);
    }
    this.visuals.clear();
    this.chevronGeo.dispose();
    this.crimeHaloGeo.dispose();
    this.sosRingGeo.dispose();
  }
}
