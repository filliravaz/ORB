import type {
  CelestialBodyData,
  PoiSummaryData,
  UniverseSystemData,
} from '../../types/assets';
import type { PositionDto } from '../../types/telemetry';
import { isGroundedSurfacePoi } from './groundedPoiHelpers.ts';
import { isSurfacePoi } from './poiVisibility.ts';
import { isSpinningBodyKind, type BodyFixedRef } from './bodyFrame.ts';

export interface Float64Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ResolvedPosition {
  x: number;
  y: number;
  z: number;
  resolvedFrame: string;
  isMapped: boolean;
  parentBodyId?: string | null;
  matchedPoiId?: string | null;
  /**
   * Set when the position is fixed to a spinning body (planet/moon surface, or a body-relative
   * frame). `x/y/z` is the un-spun position; consumers rotate `local` by the body's spin angle.
   */
  bodyFixed?: BodyFixedRef | null;
}

export type ExtendedCelestialBody = CelestialBodyData & {
  referenceFrameAliases?: string[];
  texturePath?: string;
  textures?: {
    lowRes?: string;
    standard?: string;
  };
  innerRadiusMeters?: number;
  outerRadiusMeters?: number;
  inclinationDeg?: number;
};

export type ExtendedPoiSummary = PoiSummaryData & {
  referenceFrameAliases?: string[];
};

interface FrameLookupEntry {
  origin: Float64Vec3;
  label: string;
  bodyId: string | null;
  poiId: string | null;
  normalizedKey: string;
  compactKey: string;
  /** Spin-frame anchor: centre of the spinning body and the anchor's offset from that centre. */
  bodyFixedCenter: Float64Vec3 | null;
  bodyFixedAnchorLocal: Float64Vec3 | null;
  bodyFixedBodyId: string | null;
}

function makeBodyFixed(entry: FrameLookupEntry, lx: number, ly: number, lz: number): BodyFixedRef | null {
  if (!entry.bodyFixedCenter || !entry.bodyFixedBodyId || !entry.bodyFixedAnchorLocal) return null;
  const a = entry.bodyFixedAnchorLocal;
  return {
    bodyId: entry.bodyFixedBodyId,
    center: { ...entry.bodyFixedCenter },
    local: { x: a.x + lx, y: a.y + ly, z: a.z + lz },
  };
}

const FRAME_PREFIX_RE = /^(?:objectcontainer|oc|zone|starmap|grid|ref|ooc)[_:\-\s]+/i;

export function normalizeFrameKey(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const stripped = trimmed.replace(FRAME_PREFIX_RE, '');
  return stripped
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function compactFrameKey(normalized: string): string {
  return normalized.replace(/_/g, '');
}

export class ReferenceFrameResolver {
  private system: UniverseSystemData | null = null;
  private exactMap = new Map<string, FrameLookupEntry>();
  private compactMap = new Map<string, FrameLookupEntry>();
  private allEntries: FrameLookupEntry[] = [];
  private rootKeys = new Set<string>();
  private bodyKindById = new Map<string, string>();

  constructor(system?: UniverseSystemData | null) {
    this.setSystem(system ?? null);
  }

  public setSystem(system: UniverseSystemData | null): void {
    this.system = system;
    this.exactMap.clear();
    this.compactMap.clear();
    this.allEntries = [];
    this.rootKeys.clear();
    this.bodyKindById.clear();

    if (!system) return;

    const rootCandidates = [
      system.id,
      system.name,
      'system',
      'universe',
      'solarsystem',
      'root',
      'global',
    ];
    for (const candidate of rootCandidates) {
      const norm = normalizeFrameKey(candidate);
      if (norm) {
        this.rootKeys.add(norm);
        this.rootKeys.add(compactFrameKey(norm));
      }
    }

    const bodies: ExtendedCelestialBody[] = [];
    if (system.star) {
      bodies.push(system.star as ExtendedCelestialBody);
    }
    for (const b of system.bodies) {
      bodies.push(b as ExtendedCelestialBody);
    }

    for (const body of bodies) {
      this.bodyKindById.set(body.id, body.kind ?? '');
    }

    for (const body of bodies) {
      const origin: Float64Vec3 = {
        x: Number(body.position?.x ?? 0),
        y: Number(body.position?.y ?? 0),
        z: Number(body.position?.z ?? 0),
      };
      const spins = isSpinningBodyKind(body.kind);
      const keys = new Set<string>();
      if (body.id) keys.add(body.id);
      if (body.name) keys.add(body.name);
      if (body.referenceFrame) keys.add(body.referenceFrame);
      if (Array.isArray(body.referenceFrameAliases)) {
        for (const alias of body.referenceFrameAliases) {
          if (alias) keys.add(alias);
        }
      }

      for (const rawKey of keys) {
        this.registerEntry(rawKey, {
          origin,
          label: body.name || body.id,
          bodyId: body.id,
          poiId: null,
          bodyFixedCenter: spins ? origin : null,
          bodyFixedAnchorLocal: spins ? { x: 0, y: 0, z: 0 } : null,
          bodyFixedBodyId: spins ? body.id : null,
        });
      }
    }

    const pois = (system.pois ?? []) as ExtendedPoiSummary[];
    for (const poi of pois) {
      const origin: Float64Vec3 = {
        x: Number(poi.position?.x ?? 0),
        y: Number(poi.position?.y ?? 0),
        z: Number(poi.position?.z ?? 0),
      };
      const keys = new Set<string>();
      if (poi.id) keys.add(poi.id);
      if (poi.name) keys.add(poi.name);
      if (poi.referenceFrame) keys.add(poi.referenceFrame);
      if (Array.isArray(poi.referenceFrameAliases)) {
        for (const alias of poi.referenceFrameAliases) {
          if (alias) keys.add(alias);
        }
      }

      // Surface POIs are body-fixed: their offset from the parent body centre is in the spin frame.
      const parentId = poi.parentBodyId ?? null;
      const parentKind = parentId ? this.bodyKindById.get(parentId) : undefined;
      const parent = parentId ? bodies.find((b) => b.id === parentId) : undefined;
      const surface = parent !== undefined &&
        isGroundedSurfacePoi(isSurfacePoi(poi.category, parentKind), poi.category, parentKind);
      const bodyCenter: Float64Vec3 | null = parent
        ? {
            x: Number(parent.position?.x ?? 0),
            y: Number(parent.position?.y ?? 0),
            z: Number(parent.position?.z ?? 0),
          }
        : null;
      const anchorLocal: Float64Vec3 | null =
        surface && bodyCenter
          ? { x: origin.x - bodyCenter.x, y: origin.y - bodyCenter.y, z: origin.z - bodyCenter.z }
          : null;

      for (const rawKey of keys) {
        this.registerEntry(rawKey, {
          origin,
          label: poi.name || poi.id,
          bodyId: parentId,
          poiId: poi.id,
          bodyFixedCenter: anchorLocal ? bodyCenter : null,
          bodyFixedAnchorLocal: anchorLocal,
          bodyFixedBodyId: anchorLocal ? parentId : null,
        });
      }
    }
  }

  private registerEntry(
    rawKey: string,
    meta: Omit<FrameLookupEntry, 'normalizedKey' | 'compactKey'>,
  ): void {
    const normalizedKey = normalizeFrameKey(rawKey);
    if (!normalizedKey) return;
    const compactKey = compactFrameKey(normalizedKey);

    const entry: FrameLookupEntry = {
      ...meta,
      normalizedKey,
      compactKey,
    };

    if (!this.exactMap.has(normalizedKey)) {
      this.exactMap.set(normalizedKey, entry);
    }
    if (!this.compactMap.has(compactKey)) {
      this.compactMap.set(compactKey, entry);
    }
    this.allEntries.push(entry);
  }

  public resolve(position: PositionDto | null | undefined): ResolvedPosition | null {
    if (!position || !position.coords) {
      return null;
    }

    const lx = Number(position.coords.x);
    const ly = Number(position.coords.y);
    const lz = Number(position.coords.z);
    if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) {
      return null;
    }

    const rawFrame = (position.referenceFrame ?? '').trim();

    if (!this.system) {
      return {
        x: lx,
        y: ly,
        z: lz,
        resolvedFrame: rawFrame || 'system',
        isMapped: false,
      };
    }

    const norm = normalizeFrameKey(rawFrame);
    const compact = compactFrameKey(norm);

    if (!norm || this.rootKeys.has(norm) || this.rootKeys.has(compact)) {
      return {
        x: lx,
        y: ly,
        z: lz,
        resolvedFrame: this.system.name || this.system.id,
        isMapped: true,
        parentBodyId: null,
        matchedPoiId: null,
        bodyFixed: null,
      };
    }

    const exact = this.exactMap.get(norm) ?? this.compactMap.get(compact);
    if (exact) {
      return {
        x: exact.origin.x + lx,
        y: exact.origin.y + ly,
        z: exact.origin.z + lz,
        resolvedFrame: exact.label,
        isMapped: true,
        parentBodyId: exact.bodyId,
        matchedPoiId: exact.poiId,
        bodyFixed: makeBodyFixed(exact, lx, ly, lz),
      };
    }

    // Fallback suffix / token containment match for verbose game container IDs
    // (e.g. "OOC_System_Planet_Name" matching "planet_name").
    let bestMatch: FrameLookupEntry | null = null;
    let bestLen = 0;
    for (const entry of this.allEntries) {
      if (entry.compactKey.length < 4) continue;
      if (
        compact.endsWith(entry.compactKey) ||
        compact.includes(entry.compactKey)
      ) {
        if (entry.compactKey.length > bestLen) {
          bestMatch = entry;
          bestLen = entry.compactKey.length;
        }
      }
    }

    if (bestMatch) {
      return {
        x: bestMatch.origin.x + lx,
        y: bestMatch.origin.y + ly,
        z: bestMatch.origin.z + lz,
        resolvedFrame: bestMatch.label,
        isMapped: true,
        parentBodyId: bestMatch.bodyId,
        matchedPoiId: bestMatch.poiId,
        bodyFixed: makeBodyFixed(bestMatch, lx, ly, lz),
      };
    }

    // Unknown reference frame: fall back cleanly to system-origin coords
    return {
      x: lx,
      y: ly,
      z: lz,
      resolvedFrame: rawFrame || 'unmapped',
      isMapped: false,
      parentBodyId: null,
      matchedPoiId: null,
    };
  }
}
