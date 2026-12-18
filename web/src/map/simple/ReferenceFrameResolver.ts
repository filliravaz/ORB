import type {
  CelestialBodyData,
  PoiSummaryData,
  UniverseSystemData,
} from '../../types/assets';
import type { PositionDto } from '../../types/telemetry';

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

  constructor(system?: UniverseSystemData | null) {
    this.setSystem(system ?? null);
  }

  public setSystem(system: UniverseSystemData | null): void {
    this.system = system;
    this.exactMap.clear();
    this.compactMap.clear();
    this.allEntries = [];
    this.rootKeys.clear();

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
      const origin: Float64Vec3 = {
        x: Number(body.position?.x ?? 0),
        y: Number(body.position?.y ?? 0),
        z: Number(body.position?.z ?? 0),
      };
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

      for (const rawKey of keys) {
        this.registerEntry(rawKey, {
          origin,
          label: poi.name || poi.id,
          bodyId: poi.parentBodyId ?? null,
          poiId: poi.id,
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
