import type {
  CelestialBodyData,
  PoiSummaryData,
  UniverseSystemData,
} from '../../types/assets';
import type { PositionDto } from '../../types/telemetry';
import { isGroundedPoi } from './poiVisibility.ts';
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
  isStar: boolean;
  normalizedKey: string;
  compactKey: string;
  /** Spin-frame anchor: centre of the spinning body and the anchor's offset from that centre. */
  bodyFixed: BodyFixedRef | null;
}

function entrySpecificity(entry: FrameLookupEntry): number {
  if (entry.poiId) return 3;
  if (!entry.isStar) return 2;
  return 1;
}

function makeBodyFixed(entry: FrameLookupEntry, lx: number, ly: number, lz: number): BodyFixedRef | null {
  if (!entry.bodyFixed) return null;
  const { bodyId, center, local: a } = entry.bodyFixed;
  return {
    bodyId,
    center: { ...center },
    local: { x: a.x + lx, y: a.y + ly, z: a.z + lz },
  };
}

const FRAME_PREFIX_RE = /^(?:objectcontainer|oc|zone|starmap|grid|ref|ooc)[_:\-\s]+/i;

const GENERIC_ROOT_KEYS = new Set([
  'system',
  'universe',
  'solarsystem',
  'root',
  'global',
]);

const KNOWN_SC_SYSTEMS = [
  'stanton',
  'pyro',
  'nyx',
  'terra',
  'magnus',
  'castra',
  'hadrian',
  'odin',
  'sol',
];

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
  private otherSystemKeys = new Set<string>();

  constructor(system?: UniverseSystemData | null, knownSystems?: readonly string[]) {
    this.setSystem(system ?? null, knownSystems);
  }

  public setSystem(system: UniverseSystemData | null, knownSystems?: readonly string[]): void {
    this.system = system;
    this.exactMap.clear();
    this.compactMap.clear();
    this.allEntries = [];
    this.rootKeys.clear();
    this.otherSystemKeys.clear();

    if (!system) return;

    const ownKeys = new Set<string>();
    const addOwn = (raw?: string | null) => {
      if (!raw) return;
      const norm = normalizeFrameKey(raw);
      if (norm) {
        ownKeys.add(norm);
        ownKeys.add(compactFrameKey(norm));
      }
    };

    addOwn(system.id);
    addOwn(system.name);
    if (system.star) {
      addOwn(system.star.id);
      addOwn(system.star.name);
    }

    for (const candidate of [system.id, system.name, system.star?.id, system.star?.name]) {
      if (!candidate) continue;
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
      addOwn(b.id);
      addOwn(b.name);
    }

    const otherCandidates = new Set<string>(KNOWN_SC_SYSTEMS);
    if (knownSystems) {
      for (const s of knownSystems) {
        if (s) otherCandidates.add(s);
      }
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
          isStar: body.kind === 'star',
          bodyFixed: spins ? { bodyId: body.id, center: origin, local: { x: 0, y: 0, z: 0 } } : null,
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
      // Game location hierarchies name jump stations "<Target> Gateway" while map assets use "<Src> - <Target> Jump Point".
      if (poi.category === 'jumpPoint' || poi.poiType === 'jumpGate') {
        const target =
          poi.gateTargetSystemId ||
          poi.name?.match(/-\s*([a-z0-9]+)\s+jump\s+point/i)?.[1];
        if (target) {
          keys.add(`${target} Gateway`);
          otherCandidates.add(target);
        }
      }

      // Surface POIs are body-fixed: their offset from the parent body centre is in the spin frame.
      const parentId = poi.parentBodyId ?? null;
      const parent = parentId ? bodies.find((b) => b.id === parentId) : undefined;
      const bodyCenter: Float64Vec3 | null = parent
        ? {
            x: Number(parent.position?.x ?? 0),
            y: Number(parent.position?.y ?? 0),
            z: Number(parent.position?.z ?? 0),
          }
        : null;
      const anchorLocal: Float64Vec3 | null =
        bodyCenter && isGroundedPoi(poi, parent)
          ? { x: origin.x - bodyCenter.x, y: origin.y - bodyCenter.y, z: origin.z - bodyCenter.z }
          : null;

      for (const rawKey of keys) {
        this.registerEntry(rawKey, {
          origin,
          label: poi.name || poi.id,
          bodyId: parentId,
          poiId: poi.id,
          isStar: false,
          bodyFixed:
            anchorLocal && bodyCenter && parentId
              ? { bodyId: parentId, center: bodyCenter, local: anchorLocal }
              : null,
        });
      }
    }

    for (const candidate of otherCandidates) {
      const norm = normalizeFrameKey(candidate);
      if (!norm) continue;
      const compact = compactFrameKey(norm);
      if (ownKeys.has(norm) || ownKeys.has(compact)) continue;
      this.otherSystemKeys.add(norm);
      this.otherSystemKeys.add(compact);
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

    if (!norm) {
      // Empty reference frame has no system/location context; never anchor at the sun.
      return {
        x: lx,
        y: ly,
        z: lz,
        resolvedFrame: 'unmapped',
        isMapped: false,
        parentBodyId: null,
        matchedPoiId: null,
      };
    }

    if (this.belongsToOtherSystem(rawFrame, norm)) {
      return null;
    }

    if (this.rootKeys.has(norm) || this.rootKeys.has(compact)) {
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

    if (GENERIC_ROOT_KEYS.has(norm) || GENERIC_ROOT_KEYS.has(compact)) {
      const hasCoords = lx !== 0 || ly !== 0 || lz !== 0;
      return {
        x: lx,
        y: ly,
        z: lz,
        resolvedFrame: this.system.name || this.system.id,
        isMapped: hasCoords,
        parentBodyId: null,
        matchedPoiId: null,
        bodyFixed: null,
      };
    }

    // Location hierarchies (e.g. "Stanton > microTech > New Babbage > Hangar 04"):
    // check each segment and pick the most specific match (POI > planet/moon > star).
    if (rawFrame.includes('>')) {
      let best: FrameLookupEntry | null = null;
      let bestSpec = 0;
      let bestLen = 0;
      for (const segment of rawFrame.split('>')) {
        const match = this.matchKey(segment);
        if (!match) continue;
        const spec = entrySpecificity(match);
        if (spec > bestSpec || (spec === bestSpec && match.compactKey.length > bestLen)) {
          best = match;
          bestSpec = spec;
          bestLen = match.compactKey.length;
        }
      }
      if (best) {
        return this.toResolved(best, lx, ly, lz);
      }
    }

    const matched = this.matchKey(rawFrame);
    if (matched) {
      return this.toResolved(matched, lx, ly, lz);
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

  private toResolved(entry: FrameLookupEntry, lx: number, ly: number, lz: number): ResolvedPosition {
    return {
      x: entry.origin.x + lx,
      y: entry.origin.y + ly,
      z: entry.origin.z + lz,
      resolvedFrame: entry.label,
      isMapped: true,
      parentBodyId: entry.bodyId,
      matchedPoiId: entry.poiId,
      bodyFixed: makeBodyFixed(entry, lx, ly, lz),
    };
  }

  private matchKey(rawKey: string): FrameLookupEntry | null {
    const norm = normalizeFrameKey(rawKey);
    if (!norm) return null;
    const compact = compactFrameKey(norm);

    const exact = this.exactMap.get(norm) ?? this.compactMap.get(compact);
    if (exact) {
      return exact;
    }

    // Fallback suffix / token containment match for verbose game container IDs
    // (e.g. "OOC_System_Planet_Name" matching "planet_name").
    // Never substring-match star entries: strings like "Pyro Gateway" refer to
    // a jump gate leading to Pyro from another system, not the Pyro star itself.
    let bestMatch: FrameLookupEntry | null = null;
    let bestSpec = 0;
    let bestLen = 0;
    for (const entry of this.allEntries) {
      if (entry.isStar || entry.compactKey.length < 4) continue;
      if (
        compact.endsWith(entry.compactKey) ||
        compact.includes(entry.compactKey)
      ) {
        const spec = entrySpecificity(entry);
        if (spec > bestSpec || (spec === bestSpec && entry.compactKey.length > bestLen)) {
          bestMatch = entry;
          bestSpec = spec;
          bestLen = entry.compactKey.length;
        }
      }
    }

    return bestMatch;
  }

  private belongsToOtherSystem(rawFrame: string, normalizedFull: string): boolean {
    if (this.otherSystemKeys.size === 0) return false;

    if (rawFrame.includes('>')) {
      for (const segment of rawFrame.split('>')) {
        const segNorm = normalizeFrameKey(segment);
        if (!segNorm) continue;
        if (
          this.otherSystemKeys.has(segNorm) ||
          this.otherSystemKeys.has(compactFrameKey(segNorm))
        ) {
          return true;
        }
      }
      return false;
    }

    if (
      this.otherSystemKeys.has(normalizedFull) ||
      this.otherSystemKeys.has(compactFrameKey(normalizedFull))
    ) {
      return true;
    }

    const firstToken = normalizedFull.split('_')[0];
    if (
      firstToken &&
      this.otherSystemKeys.has(firstToken) &&
      !normalizedFull.endsWith('_gateway') &&
      !normalizedFull.includes('jump_point') &&
      !normalizedFull.includes('jumppoint')
    ) {
      return true;
    }

    return false;
  }
}
