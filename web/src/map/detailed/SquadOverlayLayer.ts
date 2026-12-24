import * as THREE from 'three';
import {
  getActiveSosCallsigns,
  isSosAlert,
} from '../../components/flat/telemetryHelpers';
import { useFleetStore, type PilotState } from '../../store/fleetStore';
import type { AssetVec3 } from '../../types/assets';
import type { ActorHealthDto, AlertDto } from '../../types/telemetry';
import { ShipModelCache, type ShipClassAsset } from '../shared/ShipModelCache.ts';
import {
  assignSpreadIndices,
  isZeroCoords,
  markerKindFor,
  shipClassKey,
  spreadOffset,
} from '../shared/playerMarkers.ts';

/** Tactical ship markers are scaled up from the star-map size so they read at POI zoom. */
const TACTICAL_SHIP_SCALE = 2.5;
/** Spacing (metres) between approximate players sharing the POI origin. */
const APPROX_SPREAD_METERS = 12;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export type PilotTacticalStatus = 'healthy' | 'injured' | 'critical';

const STATUS_HEX: Record<PilotTacticalStatus, string> = {
  healthy: '#38bdf8',
  injured: '#f59e0b',
  critical: '#ef4444',
};

interface PilotVisualEntry {
  pilotId: string;
  group: THREE.Group;
  beaconMesh: THREE.Mesh;
  beaconMat: THREE.MeshStandardMaterial;
  baseRingMesh: THREE.Mesh;
  baseRingMat: THREE.MeshBasicMaterial;
  selectedRingMesh: THREE.Mesh;
  selectedRingMat: THREE.MeshBasicMaterial;
  sosRingMesh: THREE.Mesh;
  sosRingMat: THREE.MeshBasicMaterial;
  aimPivot: THREE.Group;
  aimConeMesh: THREE.Mesh;
  aimConeMat: THREE.MeshBasicMaterial;
  dropLine: THREE.Line;
  dropLineGeom: THREE.BufferGeometry;
  dropLineMat: THREE.LineBasicMaterial;
  groundDotMesh: THREE.Mesh;
  groundDotMat: THREE.MeshBasicMaterial;
  prevPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  smoothedPos: THREE.Vector3;
  hasInitializedPos: boolean;
  lastSampleServerTs: number;
  interpStartMs: number;
  interpDurationMs: number;
  labelEl: HTMLButtonElement;
  callsignEl: HTMLSpanElement;
  metaEl: HTMLSpanElement;
  badgeEl: HTMLSpanElement;
  lastRenderedTagKey: string;
  arrowMesh: THREE.Mesh;
  shipMesh: THREE.Mesh;
  shipRim: THREE.LineSegments;
  shipGeomRef: THREE.BufferGeometry | null;
  /** Telemetry sent zero coordinates: the marker is approximate and spread around the POI origin. */
  approximate: boolean;
}

export function getInjuredLimbs(health: ActorHealthDto | null): string[] {
  if (!health) return [];
  const limbs: [string, string][] = [
    ['HD', health.head],
    ['TR', health.torso],
    ['LA', health.leftArm],
    ['RA', health.rightArm],
    ['LL', health.leftLeg],
    ['RL', health.rightLeg],
  ];
  return limbs
    .filter(([, state]) => {
      const s = (state || '').trim().toLowerCase();
      return s.length > 0 && s !== 'normal' && s !== 'healthy' && s !== 'none';
    })
    .map(([code]) => code);
}

export function classifyPilotStatus(pilot: PilotState): PilotTacticalStatus {
  const status = pilot.status;
  const actorHealth = status?.actorHealth ?? null;
  const loco = (status?.locomotion ?? '').toLowerCase();

  if (
    (actorHealth && actorHealth.health <= 0) ||
    loco.includes('down') ||
    loco.includes('dead') ||
    loco.includes('incap') ||
    (status?.crimeStat ?? 0) > 0
  ) {
    return 'critical';
  }

  const injuredLimbs = getInjuredLimbs(actorHealth);
  if ((actorHealth && actorHealth.health < 80) || injuredLimbs.length > 0) {
    return 'injured';
  }

  return 'healthy';
}

export function hasActiveSosAlert(
  pilot: PilotState,
  alerts: AlertDto[],
): boolean {
  const lowerCallsign = pilot.callsign.trim().toLowerCase();
  return alerts.some(
    (alert) =>
      alert.sender.trim().toLowerCase() === lowerCallsign && isSosAlert(alert),
  );
}

function toLocalMeters(
  coords: { x: number; y: number; z: number },
  origin: AssetVec3,
  out: THREE.Vector3,
): THREE.Vector3 {
  // Star Citizen Z-up (+X East, +Y North, +Z Up) -> Three.js Y-up (+X East, +Y Up, -Z North)
  return out.set(
    coords.x - origin.x,
    coords.z - origin.z,
    -(coords.y - origin.y),
  );
}

function getLatestSample(pilot: PilotState): {
  coords: { x: number; y: number; z: number };
  ts: number;
} | null {
  const history = pilot.positionHistory;
  const latest = history.length > 0 ? history[history.length - 1] : null;
  const coords = latest?.position.coords ?? pilot.position?.coords ?? null;
  if (!coords) return null;
  return { coords, ts: latest?.ts ?? pilot.lastSeenMs };
}

export class SquadOverlayLayer {
  readonly rootGroup: THREE.Group;

  private readonly labelContainer: HTMLElement | null;
  private readonly onSelectPilot: (pilotId: string) => void;
  private readonly entries = new Map<string, PilotVisualEntry>();
  private poiOrigin: AssetVec3 = { x: 0, y: 0, z: 0 };
  private elapsedSec = 0;
  private readonly shipModels = new ShipModelCache();
  private readonly shipRequested = new Set<string>();
  private readonly emptyGeo = new THREE.BufferGeometry();
  private readonly arrowGeom: THREE.ConeGeometry;
  private spreadDirty = true;
  private readonly spreadIdx = new Map<string, number>();

  // Shared geometries across all pilot markers
  private readonly beaconGeom: THREE.OctahedronGeometry;
  private readonly baseRingGeom: THREE.RingGeometry;
  private readonly selectedRingGeom: THREE.RingGeometry;
  private readonly sosRingGeom: THREE.RingGeometry;
  private readonly aimConeGeom: THREE.ConeGeometry;
  private readonly groundDotGeom: THREE.RingGeometry;

  // Scratch vectors to avoid per-frame GC churn
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpAimDir = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly forwardAxis = new THREE.Vector3(0, 0, -1);

  constructor(
    labelContainer: HTMLElement | null,
    onSelectPilot: (pilotId: string) => void,
  ) {
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'orb-squad-overlay';
    this.labelContainer = labelContainer;
    this.onSelectPilot = onSelectPilot;

    this.beaconGeom = new THREE.OctahedronGeometry(0.65, 0);
    this.baseRingGeom = new THREE.RingGeometry(0.8, 1.05, 24);
    this.baseRingGeom.rotateX(-Math.PI / 2);

    this.selectedRingGeom = new THREE.RingGeometry(1.25, 1.5, 32);
    this.selectedRingGeom.rotateX(-Math.PI / 2);

    this.sosRingGeom = new THREE.RingGeometry(1.0, 1.35, 32);
    this.sosRingGeom.rotateX(-Math.PI / 2);

    // Aim cone pointing along -Z (apex at origin, base at z = -7.5m)
    this.aimConeGeom = new THREE.ConeGeometry(2.1, 7.5, 18, 1, true);
    this.aimConeGeom.rotateX(Math.PI / 2);
    this.aimConeGeom.translate(0, 0, -3.75);

    this.groundDotGeom = new THREE.RingGeometry(0.18, 0.42, 16);
    this.groundDotGeom.rotateX(-Math.PI / 2);

    // On-foot / EVA arrow: cone with its tip along +Y (the marker's forward axis)
    this.arrowGeom = new THREE.ConeGeometry(0.45, 1.3, 10);
  }

  setPoiOrigin(origin: AssetVec3): void {
    this.poiOrigin = { ...origin };
    // Reset smoothing when switching POIs so beacons snap cleanly
    for (const entry of this.entries.values()) {
      entry.hasInitializedPos = false;
    }
  }

  getPilotWorldPosition(pilotId: string): THREE.Vector3 | null {
    const entry = this.entries.get(pilotId);
    if (!entry || !entry.group.visible) return null;
    return entry.smoothedPos.clone();
  }

  update(
    dt: number,
    camera: THREE.Camera,
    viewportWidth: number,
    viewportHeight: number,
  ): void {
    this.elapsedSec += dt;
    const state = useFleetStore.getState();
    const { pilots, alerts, selectedPilotId } = state;
    const nowPerfMs = performance.now();
    const sosCallsigns = getActiveSosCallsigns(alerts);

    // Remove stale pilot visuals
    for (const [pilotId, entry] of this.entries.entries()) {
      if (!(pilotId in pilots)) {
        this.removeEntry(entry);
        this.entries.delete(pilotId);
      }
    }

    if (this.spreadDirty) {
      this.spreadDirty = false;
      const entries: Array<{ id: string; anchorKey: string }> = [];
      for (const e of this.entries.values()) {
        if (e.approximate && e.hasInitializedPos) entries.push({ id: e.pilotId, anchorKey: 'poi' });
      }
      this.spreadIdx.clear();
      for (const [id, idx] of assignSpreadIndices(entries)) this.spreadIdx.set(id, idx);
    }

    for (const pilot of Object.values(pilots)) {
      let entry = this.entries.get(pilot.pilotId);
      if (!entry) {
        entry = this.createEntry(pilot.pilotId);
        this.entries.set(pilot.pilotId, entry);
      }

      const sample = getLatestSample(pilot);
      if (!sample) {
        entry.group.visible = false;
        entry.dropLine.visible = false;
        entry.groundDotMesh.visible = false;
        entry.labelEl.style.display = 'none';
        continue;
      }

      if (!entry.hasInitializedPos || sample.ts !== entry.lastSampleServerTs) {
        entry.approximate = isZeroCoords(sample.coords);
        if (entry.approximate) {
          // No full position yet: anchor at the POI origin (spread below)
          this.tmpTargetPos.set(0, 0, 0);
        } else {
          toLocalMeters(sample.coords, this.poiOrigin, this.tmpTargetPos);
        }
        this.spreadDirty = true;
        const jumped =
          entry.hasInitializedPos &&
          (sample.ts < entry.lastSampleServerTs ||
            sample.ts - entry.lastSampleServerTs > 5000);
        if (!entry.hasInitializedPos || jumped) {
          entry.prevPos.copy(this.tmpTargetPos);
          entry.targetPos.copy(this.tmpTargetPos);
          entry.smoothedPos.copy(this.tmpTargetPos);
          entry.hasInitializedPos = true;
          entry.interpStartMs = nowPerfMs;
          entry.interpDurationMs = 0;
        } else {
          const dtServer = sample.ts - entry.lastSampleServerTs;
          entry.prevPos.copy(entry.smoothedPos);
          entry.targetPos.copy(this.tmpTargetPos);
          entry.interpDurationMs = Math.min(Math.max(dtServer, 120), 600);
          entry.interpStartMs = nowPerfMs;
        }
        entry.lastSampleServerTs = sample.ts;
      }

      const t =
        entry.interpDurationMs > 0
          ? Math.max(0, Math.min(1, (nowPerfMs - entry.interpStartMs) / entry.interpDurationMs))
          : 1;
      entry.smoothedPos.lerpVectors(entry.prevPos, entry.targetPos, t);
      if (entry.approximate) {
        const idx = this.spreadIdx.get(pilot.pilotId) ?? 0;
        if (idx > 0) {
          const off = spreadOffset(idx, APPROX_SPREAD_METERS);
          entry.smoothedPos.x += off.x;
          entry.smoothedPos.z += off.y;
        }
      }

      entry.group.visible = true;
      entry.group.position.copy(entry.smoothedPos);
      // Slight bob on the beacon diamond above the avatar base
      entry.beaconMesh.position.y = 1.25 + Math.sin(this.elapsedSec * 3.2) * 0.12;
      entry.beaconMesh.rotation.y = this.elapsedSec * 1.4;

      // Status color & SOS pulse
      const tacticalStatus = classifyPilotStatus(pilot);
      const statusHex = STATUS_HEX[tacticalStatus];
      entry.beaconMat.color.set(statusHex);
      entry.beaconMat.emissive.set(statusHex);
      entry.baseRingMat.color.set(statusHex);
      entry.aimConeMat.color.set(statusHex);
      entry.dropLineMat.color.set(statusHex);
      entry.groundDotMat.color.set(statusHex);

      const isSelected = selectedPilotId === pilot.pilotId;
      entry.selectedRingMesh.visible = isSelected;
      if (isSelected) {
        entry.selectedRingMesh.rotation.y = -this.elapsedSec * 1.6;
      }

      const isSos = sosCallsigns.has(pilot.callsign.trim().toLowerCase());
      entry.sosRingMesh.visible = isSos;
      if (isSos) {
        const pulse = (this.elapsedSec * 1.5) % 1;
        const scale = 1 + pulse * 3.2;
        entry.sosRingMesh.scale.set(scale, 1, scale);
        entry.sosRingMat.opacity = (1 - pulse) * 0.85;
      }

      // Aim / Look Cone oriented by aimDirection (headingDeg, pitchDeg)
      const aim = pilot.position?.aimDirection;
      if (aim) {
        const yawRad = THREE.MathUtils.degToRad(aim.headingDeg || 0);
        const pitchRad = THREE.MathUtils.degToRad(aim.pitchDeg || 0);
        const cosPitch = Math.cos(pitchRad);
        this.tmpAimDir.set(
          Math.sin(yawRad) * cosPitch,
          Math.sin(pitchRad),
          -Math.cos(yawRad) * cosPitch,
        );
        if (this.tmpAimDir.lengthSq() > 0.0001) {
          this.tmpAimDir.normalize();
          this.tmpQuat.setFromUnitVectors(this.forwardAxis, this.tmpAimDir);
          entry.aimPivot.visible = true;
          entry.aimPivot.position.y = 1.4;
          entry.aimPivot.quaternion.copy(this.tmpQuat);
        } else {
          entry.aimPivot.visible = false;
        }
      } else {
        entry.aimPivot.visible = false;
      }

      // Marker: ship model when seated in a known class, otherwise an arrow (replaces the beacon)
      const kind = markerKindFor(pilot.status?.locomotion, pilot.status?.shipClass);
      const asset = kind === 'ship' ? this.shipAssetFor(pilot.status?.shipClass ?? '') : null;
      entry.beaconMesh.visible = false;
      entry.shipMesh.visible = asset !== null;
      entry.arrowMesh.visible = asset === null;
      if (asset) {
        if (entry.shipGeomRef !== asset.geometry) {
          entry.shipMesh.geometry = asset.geometry;
          entry.shipRim.geometry = asset.edges;
          entry.shipGeomRef = asset.geometry;
        }
        entry.shipMesh.material = this.shipModels.material(entry.beaconMat.color.getHex());
      }
      // Orient by the aim heading (already normalised above when available)
      if (aim && this.tmpAimDir.lengthSq() > 0.0001) {
        this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpAimDir);
        entry.shipMesh.quaternion.copy(this.tmpQuat);
        entry.arrowMesh.quaternion.copy(this.tmpQuat);
      }

      // Vertical elevation drop-line from avatar to ground plane (y = 0)
      const posAttr = entry.dropLineGeom.attributes
        .position as THREE.BufferAttribute;
      posAttr.setXYZ(
        0,
        entry.smoothedPos.x,
        entry.smoothedPos.y,
        entry.smoothedPos.z,
      );
      posAttr.setXYZ(1, entry.smoothedPos.x, 0, entry.smoothedPos.z);
      posAttr.needsUpdate = true;
      entry.dropLine.visible = Math.abs(entry.smoothedPos.y) > 0.15;

      entry.groundDotMesh.visible = true;
      entry.groundDotMesh.position.set(
        entry.smoothedPos.x,
        0.04,
        entry.smoothedPos.z,
      );

      // Project 2D HTML tag
      this.updateProjectedLabel(
        entry,
        pilot,
        tacticalStatus,
        isSelected,
        isSos,
        camera,
        viewportWidth,
        viewportHeight,
      );
    }
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      this.removeEntry(entry);
    }
    this.entries.clear();
    this.beaconGeom.dispose();
    this.baseRingGeom.dispose();
    this.selectedRingGeom.dispose();
    this.sosRingGeom.dispose();
    this.aimConeGeom.dispose();
    this.groundDotGeom.dispose();
    this.arrowGeom.dispose();
    this.shipModels.dispose();
    this.emptyGeo.dispose();
  }

  /** Returns the ship asset when loaded, null while loading or unavailable; requests it once. */
  private shipAssetFor(shipClass: string): ShipClassAsset | null {
    if (!shipClass) return null;
    const cached = this.shipModels.peek(shipClass);
    if (cached !== undefined) return cached;
    const key = shipClassKey(shipClass);
    if (!this.shipRequested.has(key)) {
      this.shipRequested.add(key);
      void this.shipModels.request(shipClass);
    }
    return null;
  }

  private createEntry(pilotId: string): PilotVisualEntry {
    const group = new THREE.Group();
    group.name = `pilot-marker-${pilotId}`;

    const beaconMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(STATUS_HEX.healthy),
      emissive: new THREE.Color(STATUS_HEX.healthy),
      emissiveIntensity: 0.65,
      roughness: 0.3,
      metalness: 0.2,
    });
    const beaconMesh = new THREE.Mesh(this.beaconGeom, beaconMat);
    beaconMesh.renderOrder = 6;
    group.add(beaconMesh);

    const arrowMesh = new THREE.Mesh(this.arrowGeom, beaconMat);
    arrowMesh.position.y = 1.25;
    arrowMesh.visible = false;
    group.add(arrowMesh);

    const shipMesh = new THREE.Mesh(this.emptyGeo, this.shipModels.material(0x38bdf8));
    shipMesh.position.y = 1.25;
    shipMesh.scale.setScalar(TACTICAL_SHIP_SCALE);
    shipMesh.visible = false;
    const shipRim = new THREE.LineSegments(this.emptyGeo, this.shipModels.rim);
    shipMesh.add(shipRim);
    group.add(shipMesh);

    const baseRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(STATUS_HEX.healthy),
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const baseRingMesh = new THREE.Mesh(this.baseRingGeom, baseRingMat);
    baseRingMesh.position.y = 0.08;
    baseRingMesh.renderOrder = 5;
    group.add(baseRingMesh);

    const selectedRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#e0f2fe'),
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const selectedRingMesh = new THREE.Mesh(
      this.selectedRingGeom,
      selectedRingMat,
    );
    selectedRingMesh.position.y = 0.1;
    selectedRingMesh.visible = false;
    selectedRingMesh.renderOrder = 5;
    group.add(selectedRingMesh);

    const sosRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ef4444'),
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const sosRingMesh = new THREE.Mesh(this.sosRingGeom, sosRingMat);
    sosRingMesh.position.y = 0.14;
    sosRingMesh.visible = false;
    sosRingMesh.renderOrder = 7;
    group.add(sosRingMesh);

    const aimPivot = new THREE.Group();
    const aimConeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(STATUS_HEX.healthy),
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const aimConeMesh = new THREE.Mesh(this.aimConeGeom, aimConeMat);
    aimConeMesh.renderOrder = 5;
    aimPivot.add(aimConeMesh);
    group.add(aimPivot);

    const dropLineGeom = new THREE.BufferGeometry();
    dropLineGeom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3),
    );
    const dropLineMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(STATUS_HEX.healthy),
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const dropLine = new THREE.Line(dropLineGeom, dropLineMat);
    dropLine.frustumCulled = false;
    dropLine.renderOrder = 4;

    const groundDotMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(STATUS_HEX.healthy),
      transparent: true,
      opacity: 0.6,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const groundDotMesh = new THREE.Mesh(this.groundDotGeom, groundDotMat);
    groundDotMesh.renderOrder = 4;

    this.rootGroup.add(group, dropLine, groundDotMesh);

    // 2D Projected HTML Tag
    const labelEl = document.createElement('button');
    labelEl.type = 'button';
    labelEl.className =
      'pointer-events-auto absolute top-0 left-0 -translate-x-1/2 -translate-y-full select-none rounded border px-2 py-0.5 text-left transition-colors';
    labelEl.style.display = 'none';
    labelEl.style.willChange = 'transform';
    labelEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.onSelectPilot(pilotId);
    });

    const topRow = document.createElement('div');
    topRow.className = 'flex items-center gap-1.5 whitespace-nowrap';

    const callsignEl = document.createElement('span');
    callsignEl.className =
      'text-[11px] font-semibold tracking-wide text-slate-100';

    const badgeEl = document.createElement('span');
    badgeEl.className =
      'hidden rounded px-1 py-px text-[10px] font-bold uppercase tracking-wider';

    topRow.append(callsignEl, badgeEl);

    const metaEl = document.createElement('div');
    metaEl.className =
      'mono-telemetry text-[10px] leading-tight text-slate-300/90 whitespace-nowrap';

    labelEl.append(topRow, metaEl);
    this.labelContainer?.appendChild(labelEl);

    return {
      pilotId,
      group,
      beaconMesh,
      beaconMat,
      baseRingMesh,
      baseRingMat,
      selectedRingMesh,
      selectedRingMat,
      sosRingMesh,
      sosRingMat,
      aimPivot,
      aimConeMesh,
      aimConeMat,
      dropLine,
      dropLineGeom,
      dropLineMat,
      groundDotMesh,
      groundDotMat,
      prevPos: new THREE.Vector3(),
      targetPos: new THREE.Vector3(),
      smoothedPos: new THREE.Vector3(),
      hasInitializedPos: false,
      lastSampleServerTs: 0,
      interpStartMs: 0,
      interpDurationMs: 0,
      labelEl,
      callsignEl,
      metaEl,
      badgeEl,
      lastRenderedTagKey: '',
      arrowMesh,
      shipMesh,
      shipRim,
      shipGeomRef: null,
      approximate: false,
    };
  }

  private updateProjectedLabel(
    entry: PilotVisualEntry,
    pilot: PilotState,
    status: PilotTacticalStatus,
    isSelected: boolean,
    isSos: boolean,
    camera: THREE.Camera,
    viewportWidth: number,
    viewportHeight: number,
  ): void {
    if (!this.labelContainer || viewportWidth <= 0 || viewportHeight <= 0) {
      return;
    }

    this.tmpProj.copy(entry.smoothedPos);
    this.tmpProj.y += 2.35;
    this.tmpProj.project(camera);

    // Behind camera or outside clip frustum
    if (
      this.tmpProj.z > 1 ||
      this.tmpProj.x < -1.1 ||
      this.tmpProj.x > 1.1 ||
      this.tmpProj.y < -1.1 ||
      this.tmpProj.y > 1.1
    ) {
      entry.labelEl.style.display = 'none';
      return;
    }

    const px = (this.tmpProj.x * 0.5 + 0.5) * viewportWidth;
    const py = (-this.tmpProj.y * 0.5 + 0.5) * viewportHeight;

    entry.labelEl.style.display = 'block';
    entry.labelEl.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;

    const hp = pilot.status?.actorHealth?.health;
    const hpText = typeof hp === 'number' ? `${Math.round(hp)}%` : '--%';
    const elevText = `${entry.smoothedPos.y >= 0 ? '+' : ''}${entry.smoothedPos.y.toFixed(1)}m`;
    const injuredLimbs = getInjuredLimbs(pilot.status?.actorHealth ?? null);

    let badgeText = '';
    if (isSos) {
      badgeText = 'SOS';
    } else if (status === 'critical') {
      badgeText = (pilot.status?.crimeStat ?? 0) > 0 ? `CS${pilot.status?.crimeStat}` : 'DOWN';
    } else if (injuredLimbs.length > 0) {
      badgeText = `INJ:${injuredLimbs.slice(0, 2).join(',')}`;
    }

    const tagKey = `${pilot.callsign}|${hpText}|${elevText}|${status}|${isSelected}|${badgeText}|${entry.approximate}`;
    if (tagKey !== entry.lastRenderedTagKey) {
      entry.lastRenderedTagKey = tagKey;
      entry.callsignEl.textContent = pilot.callsign;
      entry.metaEl.textContent = `HP ${hpText} · ${elevText}${entry.approximate ? ' · approx.' : ''}`;

      if (badgeText) {
        entry.badgeEl.textContent = badgeText;
        entry.badgeEl.classList.remove('hidden');
        if (isSos || status === 'critical') {
          entry.badgeEl.className =
            'rounded bg-red-500/25 px-1 py-px text-[10px] font-bold uppercase tracking-wider text-red-300 border border-red-400/40';
        } else {
          entry.badgeEl.className =
            'rounded bg-amber-500/20 px-1 py-px text-[10px] font-bold uppercase tracking-wider text-amber-300 border border-amber-400/40';
        }
      } else {
        entry.badgeEl.className = 'hidden';
      }

      const borderColor = isSelected
        ? 'rgba(224, 242, 254, 0.9)'
        : status === 'critical'
          ? 'rgba(239, 68, 68, 0.65)'
          : status === 'injured'
            ? 'rgba(245, 158, 11, 0.6)'
            : 'rgba(56, 189, 248, 0.48)';
      entry.labelEl.style.borderColor = borderColor;
      entry.labelEl.style.background = isSelected
        ? 'rgba(14, 34, 58, 0.92)'
        : 'rgba(8, 16, 28, 0.84)';
      entry.labelEl.style.boxShadow = isSelected
        ? '0 0 14px rgba(56, 189, 248, 0.35)'
        : '0 4px 12px rgba(0, 0, 0, 0.45)';
    }
  }

  private removeEntry(entry: PilotVisualEntry): void {
    this.spreadDirty = true;
    this.rootGroup.remove(entry.group, entry.dropLine, entry.groundDotMesh);
    // Ship geometry, rim and colour materials are shared through ShipModelCache: not disposed here.
    entry.beaconMat.dispose();
    entry.baseRingMat.dispose();
    entry.selectedRingMat.dispose();
    entry.sosRingMat.dispose();
    entry.aimConeMat.dispose();
    entry.dropLineGeom.dispose();
    entry.dropLineMat.dispose();
    entry.groundDotMat.dispose();
    entry.labelEl.remove();
  }
}
