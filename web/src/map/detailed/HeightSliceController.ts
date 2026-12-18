import * as THREE from 'three';

export interface FloorPreset {
  id: string;
  label: string;
  /** Cut elevation in meters, or `null` to disable clipping (show all). */
  elevation: number | null;
}

export interface HeightSliceState {
  enabled: boolean;
  sliceHeight: number;
  minY: number;
  maxY: number;
  activePresetId: string | null;
  presets: FloorPreset[];
}

const UNCLIPPED_CONSTANT = 1_000_000;

export class HeightSliceController {
  readonly slicePlane: THREE.Plane;
  readonly ringGroup: THREE.Group;

  private enabled = false;
  private sliceHeight = 12;
  private minY = -14;
  private maxY = 14;
  private radius = 50;
  private activePresetId: string | null = 'all';
  private presets: FloorPreset[] = [];
  private ringGeometries: THREE.BufferGeometry[] = [];
  private ringMaterials: THREE.Material[] = [];

  constructor() {
    this.slicePlane = new THREE.Plane(
      new THREE.Vector3(0, -1, 0),
      UNCLIPPED_CONSTANT,
    );
    this.ringGroup = new THREE.Group();
    this.ringGroup.name = 'orb-height-slice-ring';
    this.ringGroup.visible = false;

    this.presets = this.buildDefaultPresets(this.minY, this.maxY);
    this.rebuildRingGeometry(this.radius);
    this.syncPlane();
  }

  configureBounds(
    minY: number,
    maxY: number,
    radius: number,
    customPresets?: FloorPreset[],
  ): void {
    const safeMin = Number.isFinite(minY) ? Math.floor(minY) : -15;
    const safeMax = Number.isFinite(maxY)
      ? Math.ceil(Math.max(maxY, safeMin + 4))
      : 15;
    const safeRadius = Number.isFinite(radius) ? Math.max(12, radius) : 45;

    this.minY = safeMin;
    this.maxY = safeMax;
    this.radius = safeRadius;
    this.presets =
      customPresets && customPresets.length > 0
        ? customPresets
        : this.buildDefaultPresets(this.minY, this.maxY);

    // Reset slice to show full structure on newly loaded POI
    this.enabled = false;
    this.sliceHeight = this.maxY;
    this.activePresetId =
      this.presets.find((p) => p.elevation === null)?.id ?? null;

    this.rebuildRingGeometry(this.radius);
    this.syncPlane();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.activePresetId =
        this.presets.find((p) => p.elevation === null)?.id ?? null;
    } else {
      // Clamp slice height inside bounds if it's currently at the top
      if (this.sliceHeight >= this.maxY - 0.1) {
        this.sliceHeight = Number(
          (this.minY + (this.maxY - this.minY) * 0.55).toFixed(1),
        );
      }
      this.activePresetId = this.matchPresetId(this.sliceHeight);
    }
    this.syncPlane();
  }

  setHeight(height: number): void {
    const clamped = Math.max(this.minY, Math.min(this.maxY, height));
    this.sliceHeight = Number(clamped.toFixed(1));
    this.enabled = true;
    this.activePresetId = this.matchPresetId(this.sliceHeight);
    this.syncPlane();
  }

  applyPreset(presetId: string): void {
    const preset = this.presets.find((p) => p.id === presetId);
    if (!preset) return;

    if (preset.elevation === null) {
      this.enabled = false;
      this.activePresetId = preset.id;
      this.syncPlane();
      return;
    }

    this.enabled = true;
    this.sliceHeight = Math.max(
      this.minY,
      Math.min(this.maxY, preset.elevation),
    );
    this.activePresetId = preset.id;
    this.syncPlane();
  }

  getState(): HeightSliceState {
    return {
      enabled: this.enabled,
      sliceHeight: this.sliceHeight,
      minY: this.minY,
      maxY: this.maxY,
      activePresetId: this.activePresetId,
      presets: this.presets,
    };
  }

  dispose(): void {
    this.clearRingGeometry();
  }

  private syncPlane(): void {
    if (this.enabled) {
      this.slicePlane.constant = this.sliceHeight;
      this.ringGroup.visible = true;
      this.ringGroup.position.y = this.sliceHeight;
    } else {
      this.slicePlane.constant = UNCLIPPED_CONSTANT;
      this.ringGroup.visible = false;
    }
  }

  private matchPresetId(height: number): string | null {
    for (const preset of this.presets) {
      if (
        preset.elevation !== null &&
        Math.abs(preset.elevation - height) < 0.35
      ) {
        return preset.id;
      }
    }
    return null;
  }

  private buildDefaultPresets(minY: number, maxY: number): FloorPreset[] {
    const span = Math.max(4, maxY - minY);
    return [
      { id: 'all', label: 'All', elevation: null },
      {
        id: 'roof',
        label: 'Roof',
        elevation: Number((minY + span * 0.85).toFixed(1)),
      },
      {
        id: 'floor-2',
        label: 'Floor 2',
        elevation: Number((minY + span * 0.62).toFixed(1)),
      },
      {
        id: 'floor-1',
        label: 'Floor 1',
        elevation: Number((minY + span * 0.38).toFixed(1)),
      },
      {
        id: 'sub-level',
        label: 'Sub-Level',
        elevation: Number((minY + span * 0.16).toFixed(1)),
      },
    ];
  }

  private clearRingGeometry(): void {
    while (this.ringGroup.children.length > 0) {
      this.ringGroup.remove(this.ringGroup.children[0]);
    }
    for (const geom of this.ringGeometries) {
      geom.dispose();
    }
    for (const mat of this.ringMaterials) {
      mat.dispose();
    }
    this.ringGeometries = [];
    this.ringMaterials = [];
  }

  private rebuildRingGeometry(radius: number): void {
    this.clearRingGeometry();

    const outerR = radius * 1.08;
    const innerR = radius * 0.72;
    const segments = 96;

    // Outer tactical ring
    const outerPoints: THREE.Vector3[] = [];
    const innerPoints: THREE.Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
      const theta = (i / segments) * Math.PI * 2;
      outerPoints.push(
        new THREE.Vector3(Math.cos(theta) * outerR, 0, Math.sin(theta) * outerR),
      );
      innerPoints.push(
        new THREE.Vector3(Math.cos(theta) * innerR, 0, Math.sin(theta) * innerR),
      );
    }

    const outerGeom = new THREE.BufferGeometry().setFromPoints(outerPoints);
    const outerMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#38bdf8'),
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    const outerLine = new THREE.Line(outerGeom, outerMat);
    outerLine.renderOrder = 4;

    const innerGeom = new THREE.BufferGeometry().setFromPoints(innerPoints);
    const innerMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#38bdf8'),
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    const innerLine = new THREE.Line(innerGeom, innerMat);
    innerLine.renderOrder = 4;

    // Radial tick marks around outer ring
    const tickPositions: number[] = [];
    const tickCount = 24;
    for (let i = 0; i < tickCount; i++) {
      const theta = (i / tickCount) * Math.PI * 2;
      const isMajor = i % 6 === 0;
      const startR = isMajor ? outerR - 3.2 : outerR - 1.4;
      const endR = isMajor ? outerR + 2.2 : outerR + 0.8;
      tickPositions.push(
        Math.cos(theta) * startR,
        0,
        Math.sin(theta) * startR,
        Math.cos(theta) * endR,
        0,
        Math.sin(theta) * endR,
      );
    }
    const tickGeom = new THREE.BufferGeometry();
    tickGeom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(tickPositions, 3),
    );
    const tickMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#7dd3fc'),
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const ticks = new THREE.LineSegments(tickGeom, tickMat);
    ticks.renderOrder = 4;

    // Subtle translucent horizontal slice disc
    const discGeom = new THREE.RingGeometry(innerR * 0.12, outerR, 64);
    discGeom.rotateX(-Math.PI / 2);
    const discMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#38bdf8'),
      transparent: true,
      opacity: 0.045,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const discMesh = new THREE.Mesh(discGeom, discMat);
    discMesh.renderOrder = 3;

    this.ringGeometries.push(outerGeom, innerGeom, tickGeom, discGeom);
    this.ringMaterials.push(outerMat, innerMat, tickMat, discMat);
    this.ringGroup.add(outerLine, innerLine, ticks, discMesh);
  }
}
