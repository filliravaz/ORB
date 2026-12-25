/**
 * Runtime schema validators for ORB `map-assets/` pack files.
 * Kept strictly in sync with `web/src/types/assets.ts` and the extended
 * metadata consumed by `ReferenceFrameResolver.ts`, `CelestialLayer.ts`,
 * and `PoiAssetLoader.ts`.
 */

import { POI_FRAME_TYPES, POI_TYPES } from './poi-taxonomy.mjs';

export const VALID_TIERS = new Set(['universe', 'planets', 'terrain', 'pois']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isTupleOfFiniteNumbers(value, length) {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((n) => isFiniteNumber(n))
  );
}

/**
 * Checks that a JSON asset reference is a clean POSIX relative path with no
 * traversal segments or leading slash.
 */
export function isSafeRelativePath(value) {
  if (!isNonEmptyString(value)) return false;
  if (value.includes('\0') || value.includes('\\')) return false;
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) return false;
  const parts = value.split('/');
  if (parts.some((seg) => seg === '..' || seg === '')) return false;
  return true;
}

function isRelativeOrHttpUrl(value) {
  if (!isNonEmptyString(value)) return false;
  if (value.startsWith('http://') || value.startsWith('https://')) return true;
  return isSafeRelativePath(value);
}

function validateVec3(value, path, errors) {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected object { x, y, z }`);
    return;
  }
  for (const axis of ['x', 'y', 'z']) {
    if (!isFiniteNumber(value[axis])) {
      errors.push(`${path}.${axis}: expected finite number`);
    }
  }
}

function validateCelestialBody(body, path, errors) {
  if (!isPlainObject(body)) {
    errors.push(`${path}: expected object`);
    return;
  }
  if (!isNonEmptyString(body.id)) {
    errors.push(`${path}.id: expected non-empty string`);
  }
  if (!isNonEmptyString(body.name)) {
    errors.push(`${path}.name: expected non-empty string`);
  }
  if (!isNonEmptyString(body.kind)) {
    errors.push(`${path}.kind: expected non-empty string`);
  }
  if (body.parentId !== undefined && body.parentId !== null && !isNonEmptyString(body.parentId)) {
    errors.push(`${path}.parentId: expected non-empty string or null`);
  }
  if (body.referenceFrame !== undefined && !isNonEmptyString(body.referenceFrame)) {
    errors.push(`${path}.referenceFrame: expected non-empty string`);
  }
  if (body.referenceFrameAliases !== undefined && !isStringArray(body.referenceFrameAliases)) {
    errors.push(`${path}.referenceFrameAliases: expected string[]`);
  }

  validateVec3(body.position, `${path}.position`, errors);

  if (!isFiniteNumber(body.radiusMeters) || body.radiusMeters < 0) {
    errors.push(`${path}.radiusMeters: expected finite number >= 0`);
  }
  if (
    body.orbitRadiusMeters !== undefined &&
    (!isFiniteNumber(body.orbitRadiusMeters) || body.orbitRadiusMeters < 0)
  ) {
    errors.push(`${path}.orbitRadiusMeters: expected finite number >= 0`);
  }
  if (
    body.innerRadiusMeters !== undefined &&
    (!isFiniteNumber(body.innerRadiusMeters) || body.innerRadiusMeters < 0)
  ) {
    errors.push(`${path}.innerRadiusMeters: expected finite number >= 0`);
  }
  if (
    body.outerRadiusMeters !== undefined &&
    (!isFiniteNumber(body.outerRadiusMeters) || body.outerRadiusMeters < 0)
  ) {
    errors.push(`${path}.outerRadiusMeters: expected finite number >= 0`);
  }
  if (body.inclinationDeg !== undefined && !isFiniteNumber(body.inclinationDeg)) {
    errors.push(`${path}.inclinationDeg: expected finite number`);
  }
  if (body.color !== undefined && !isNonEmptyString(body.color)) {
    errors.push(`${path}.color: expected non-empty string`);
  }
  if (body.atmosphereColor !== undefined && !isNonEmptyString(body.atmosphereColor)) {
    errors.push(`${path}.atmosphereColor: expected non-empty string`);
  }
  if (body.textureUrl !== undefined && !isRelativeOrHttpUrl(body.textureUrl)) {
    errors.push(`${path}.textureUrl: expected safe relative path or http(s) URL`);
  }
  if (body.texturePath !== undefined && !isRelativeOrHttpUrl(body.texturePath)) {
    errors.push(`${path}.texturePath: expected safe relative path or http(s) URL`);
  }
  if (body.modelUrl !== undefined && !isRelativeOrHttpUrl(body.modelUrl)) {
    errors.push(`${path}.modelUrl: expected safe relative path or http(s) URL`);
  }
  if (body.textures !== undefined) {
    if (!isPlainObject(body.textures)) {
      errors.push(`${path}.textures: expected object`);
    } else {
      if (body.textures.lowRes !== undefined && !isRelativeOrHttpUrl(body.textures.lowRes)) {
        errors.push(`${path}.textures.lowRes: expected safe relative path or http(s) URL`);
      }
      if (body.textures.standard !== undefined && !isRelativeOrHttpUrl(body.textures.standard)) {
        errors.push(`${path}.textures.standard: expected safe relative path or http(s) URL`);
      }
    }
  }
}

const POI_ENUM_FIELDS = {
  poiType: POI_TYPES,
  frameType: POI_FRAME_TYPES,
  security: ['armistice', 'hostile'],
  gateState: ['open', 'closed'],
  confidence: ['confirmed', 'inferred', 'procedural'],
};

function validatePoiSummary(poi, path, errors) {
  if (!isPlainObject(poi)) {
    errors.push(`${path}: expected object`);
    return;
  }
  if (!isNonEmptyString(poi.id)) {
    errors.push(`${path}.id: expected non-empty string`);
  }
  if (!isNonEmptyString(poi.name)) {
    errors.push(`${path}.name: expected non-empty string`);
  }
  if (!isNonEmptyString(poi.category)) {
    errors.push(`${path}.category: expected non-empty string`);
  }
  if (!isNonEmptyString(poi.systemId)) {
    errors.push(`${path}.systemId: expected non-empty string`);
  }
  if (poi.parentBodyId !== undefined && poi.parentBodyId !== null && !isNonEmptyString(poi.parentBodyId)) {
    errors.push(`${path}.parentBodyId: expected non-empty string or null`);
  }
  if (poi.referenceFrame !== undefined && !isNonEmptyString(poi.referenceFrame)) {
    errors.push(`${path}.referenceFrame: expected non-empty string`);
  }
  if (poi.referenceFrameAliases !== undefined && !isStringArray(poi.referenceFrameAliases)) {
    errors.push(`${path}.referenceFrameAliases: expected string[]`);
  }
  validateVec3(poi.position, `${path}.position`, errors);
  if (poi.manifestPath !== undefined && !isSafeRelativePath(poi.manifestPath)) {
    errors.push(`${path}.manifestPath: expected safe relative POSIX path`);
  }
  if (poi.hasDetailedManifest !== undefined && typeof poi.hasDetailedManifest !== 'boolean') {
    errors.push(`${path}.hasDetailedManifest: expected boolean`);
  }
  // Pack v2 fields; v1 packs have none of them.
  for (const [key, allowed] of Object.entries(POI_ENUM_FIELDS)) {
    if (poi[key] !== undefined && !allowed.includes(poi[key])) {
      errors.push(`${path}.${key}: expected one of ${allowed.join(', ')}`);
    }
  }
  for (const key of ['quantumTarget', 'hasLootAnchors']) {
    if (poi[key] !== undefined && typeof poi[key] !== 'boolean') {
      errors.push(`${path}.${key}: expected boolean`);
    }
  }
  if (poi.gateTargetSystemId !== undefined && !isNonEmptyString(poi.gateTargetSystemId)) {
    errors.push(`${path}.gateTargetSystemId: expected non-empty string`);
  }
}

/**
 * Validates `MapAssetCatalog` (`catalog.json`).
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateCatalog(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['catalog: expected JSON object'] };
  }

  if (!isNonEmptyString(data.version)) {
    errors.push('catalog.version: expected non-empty string');
  }
  if (data.generatedAt !== undefined && !isNonEmptyString(data.generatedAt)) {
    errors.push('catalog.generatedAt: expected non-empty string');
  }
  if (data.gameVersion !== undefined && !isNonEmptyString(data.gameVersion)) {
    errors.push('catalog.gameVersion: expected non-empty string');
  }
  if (data.poiIndexPath !== undefined && !isSafeRelativePath(data.poiIndexPath)) {
    errors.push('catalog.poiIndexPath: expected safe relative POSIX path');
  }
  if (data.tiers !== undefined) {
    if (!Array.isArray(data.tiers)) {
      errors.push('catalog.tiers: expected string[]');
    } else {
      data.tiers.forEach((tier, i) => {
        if (typeof tier !== 'string' || !VALID_TIERS.has(tier)) {
          errors.push(`catalog.tiers[${i}]: expected one of universe, planets, terrain, pois`);
        }
      });
    }
  }

  if (!Array.isArray(data.systems)) {
    errors.push('catalog.systems: expected array');
  } else {
    const seenIds = new Set();
    data.systems.forEach((sys, i) => {
      const p = `catalog.systems[${i}]`;
      if (!isPlainObject(sys)) {
        errors.push(`${p}: expected object`);
        return;
      }
      if (!isNonEmptyString(sys.id)) {
        errors.push(`${p}.id: expected non-empty string`);
      } else if (seenIds.has(sys.id)) {
        errors.push(`${p}.id: duplicate system id "${sys.id}"`);
      } else {
        seenIds.add(sys.id);
      }
      if (!isNonEmptyString(sys.name)) {
        errors.push(`${p}.name: expected non-empty string`);
      }
      if (!isSafeRelativePath(sys.path)) {
        errors.push(`${p}.path: expected safe relative POSIX path`);
      }
      if (sys.bodyCount !== undefined && (!Number.isInteger(sys.bodyCount) || sys.bodyCount < 0)) {
        errors.push(`${p}.bodyCount: expected integer >= 0`);
      }
      if (sys.poiCount !== undefined && (!Number.isInteger(sys.poiCount) || sys.poiCount < 0)) {
        errors.push(`${p}.poiCount: expected integer >= 0`);
      }
    });
  }

  if (!Array.isArray(data.pois)) {
    errors.push('catalog.pois: expected array');
  } else {
    const seenIds = new Set();
    data.pois.forEach((poi, i) => {
      const p = `catalog.pois[${i}]`;
      if (!isPlainObject(poi)) {
        errors.push(`${p}: expected object`);
        return;
      }
      if (!isNonEmptyString(poi.id)) {
        errors.push(`${p}.id: expected non-empty string`);
      } else if (seenIds.has(poi.id)) {
        errors.push(`${p}.id: duplicate poi id "${poi.id}"`);
      } else {
        seenIds.add(poi.id);
      }
      if (!isNonEmptyString(poi.name)) {
        errors.push(`${p}.name: expected non-empty string`);
      }
      if (!isNonEmptyString(poi.systemId)) {
        errors.push(`${p}.systemId: expected non-empty string`);
      }
      if (poi.parentBodyId !== undefined && !isNonEmptyString(poi.parentBodyId)) {
        errors.push(`${p}.parentBodyId: expected non-empty string`);
      }
      if (!isSafeRelativePath(poi.path)) {
        errors.push(`${p}.path: expected safe relative POSIX path`);
      }
      if (poi.category !== undefined && !isNonEmptyString(poi.category)) {
        errors.push(`${p}.category: expected non-empty string`);
      }
      if (poi.hasDetailedModel !== undefined && typeof poi.hasDetailedModel !== 'boolean') {
        errors.push(`${p}.hasDetailedModel: expected boolean`);
      }
      if (poi.viewRadiusMeters !== undefined && !(Number.isFinite(poi.viewRadiusMeters) && poi.viewRadiusMeters > 0)) {
        errors.push(`${p}.viewRadiusMeters: expected positive number`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

const POI_INDEX_COLUMNS = {
  id: [isNonEmptyString, 'non-empty string'],
  name: [isNonEmptyString, 'non-empty string'],
  systemId: [isNonEmptyString, 'non-empty string'],
  parentBodyId: [(v) => v === null || isNonEmptyString(v), 'non-empty string or null'],
  poiType: [(v) => POI_TYPES.includes(v), 'known POI type'],
  frameType: [(v) => POI_FRAME_TYPES.includes(v), 'known frame type'],
  quantumTarget: [(v) => v === 0 || v === 1, '0 or 1'],
};

/**
 * Validates `PoiIndex` (`index.json`, pack v2).
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePoiIndex(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['index: expected JSON object'] };
  }
  if (data.version !== '2') errors.push('index.version: expected "2"');
  if (data.gameVersion !== undefined && !isNonEmptyString(data.gameVersion)) {
    errors.push('index.gameVersion: expected non-empty string');
  }
  if (!Number.isInteger(data.count) || data.count < 0) {
    errors.push('index.count: expected integer >= 0');
  }
  for (const [column, [isValid, expected]] of Object.entries(POI_INDEX_COLUMNS)) {
    const values = data[column];
    if (!Array.isArray(values)) {
      errors.push(`index.${column}: expected array`);
      continue;
    }
    if (values.length !== data.count) {
      errors.push(`index.${column}: expected ${data.count} entries, got ${values.length}`);
    }
    values.forEach((value, i) => {
      if (!isValid(value)) errors.push(`index.${column}[${i}]: expected ${expected}`);
    });
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validates `UniverseSystemData` (`universe/*.json`).
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateUniverseSystem(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['system: expected JSON object'] };
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('system.id: expected non-empty string');
  }
  if (!isNonEmptyString(data.name)) {
    errors.push('system.name: expected non-empty string');
  }
  if (
    data.scaleUnitMeters !== undefined &&
    (!isFiniteNumber(data.scaleUnitMeters) || data.scaleUnitMeters <= 0)
  ) {
    errors.push('system.scaleUnitMeters: expected finite number > 0');
  }

  const seenBodyIds = new Set();
  if (data.star !== undefined) {
    validateCelestialBody(data.star, 'system.star', errors);
    if (isPlainObject(data.star) && isNonEmptyString(data.star.id)) {
      seenBodyIds.add(data.star.id);
    }
  }

  if (!Array.isArray(data.bodies)) {
    errors.push('system.bodies: expected array');
  } else {
    data.bodies.forEach((body, i) => {
      const p = `system.bodies[${i}]`;
      validateCelestialBody(body, p, errors);
      if (isPlainObject(body) && isNonEmptyString(body.id)) {
        if (seenBodyIds.has(body.id)) {
          errors.push(`${p}.id: duplicate celestial body id "${body.id}"`);
        } else {
          seenBodyIds.add(body.id);
        }
      }
    });
  }

  if (data.pois !== undefined) {
    if (!Array.isArray(data.pois)) {
      errors.push('system.pois: expected array');
    } else {
      const seenPoiIds = new Set();
      data.pois.forEach((poi, i) => {
        const p = `system.pois[${i}]`;
        validatePoiSummary(poi, p, errors);
        if (isPlainObject(poi) && isNonEmptyString(poi.id)) {
          if (seenPoiIds.has(poi.id)) {
            errors.push(`${p}.id: duplicate poi id "${poi.id}"`);
          } else {
            seenPoiIds.add(poi.id);
          }
        }
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validates `PoiManifest` (`pois/<poiId>/manifest.json`), including optional
 * `terrain` metadata consumed by `PoiAssetLoader.ts`.
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePoiManifest(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['manifest: expected JSON object'] };
  }

  if (!isNonEmptyString(data.id)) {
    errors.push('manifest.id: expected non-empty string');
  }
  if (!isNonEmptyString(data.name)) {
    errors.push('manifest.name: expected non-empty string');
  }
  if (!isNonEmptyString(data.systemId)) {
    errors.push('manifest.systemId: expected non-empty string');
  }
  if (data.referenceFrame !== undefined && !isNonEmptyString(data.referenceFrame)) {
    errors.push('manifest.referenceFrame: expected non-empty string');
  }

  validateVec3(data.origin, 'manifest.origin', errors);

  if (!isFiniteNumber(data.boundingRadiusMeters) || data.boundingRadiusMeters <= 0) {
    errors.push('manifest.boundingRadiusMeters: expected finite number > 0');
  }

  if (data.bounds !== undefined) {
    if (!isPlainObject(data.bounds)) {
      errors.push('manifest.bounds: expected object { min, max }');
    } else {
      if (!isTupleOfFiniteNumbers(data.bounds.min, 3)) {
        errors.push('manifest.bounds.min: expected [number, number, number]');
      }
      if (!isTupleOfFiniteNumbers(data.bounds.max, 3)) {
        errors.push('manifest.bounds.max: expected [number, number, number]');
      }
    }
  }

  if (data.lods !== undefined) {
    if (!isPlainObject(data.lods)) {
      errors.push('manifest.lods: expected object');
    } else {
      for (const key of ['holo', 'lowRes', 'standard']) {
        if (data.lods[key] !== undefined && !isSafeRelativePath(data.lods[key])) {
          errors.push(`manifest.lods.${key}: expected safe relative POSIX path`);
        }
      }
    }
  }

  if (data.terrain !== undefined) {
    if (!isPlainObject(data.terrain)) {
      errors.push('manifest.terrain: expected object');
    } else {
      const t = data.terrain;
      if (t.path !== undefined && !isSafeRelativePath(t.path)) {
        errors.push('manifest.terrain.path: expected safe relative POSIX path');
      }
      if (t.width !== undefined && (!Number.isInteger(t.width) || t.width < 2)) {
        errors.push('manifest.terrain.width: expected integer >= 2');
      }
      if (t.height !== undefined && (!Number.isInteger(t.height) || t.height < 2)) {
        errors.push('manifest.terrain.height: expected integer >= 2');
      }
      if (t.sizeMeters !== undefined && (!isFiniteNumber(t.sizeMeters) || t.sizeMeters <= 0)) {
        errors.push('manifest.terrain.sizeMeters: expected finite number > 0');
      }
      if (t.minHeight !== undefined && !isFiniteNumber(t.minHeight)) {
        errors.push('manifest.terrain.minHeight: expected finite number');
      }
      if (t.maxHeight !== undefined && !isFiniteNumber(t.maxHeight)) {
        errors.push('manifest.terrain.maxHeight: expected finite number');
      }
      if (
        isFiniteNumber(t.minHeight) &&
        isFiniteNumber(t.maxHeight) &&
        t.maxHeight < t.minHeight
      ) {
        errors.push('manifest.terrain.maxHeight: must be >= minHeight');
      }
    }
  }

  if (!Array.isArray(data.modules)) {
    errors.push('manifest.modules: expected array');
  } else {
    const seenIds = new Set();
    data.modules.forEach((mod, i) => {
      const p = `manifest.modules[${i}]`;
      if (!isPlainObject(mod)) {
        errors.push(`${p}: expected object`);
        return;
      }
      if (!isNonEmptyString(mod.id)) {
        errors.push(`${p}.id: expected non-empty string`);
      } else if (seenIds.has(mod.id)) {
        errors.push(`${p}.id: duplicate module instance id "${mod.id}"`);
      } else {
        seenIds.add(mod.id);
      }
      if (!isSafeRelativePath(mod.assetPath)) {
        errors.push(`${p}.assetPath: expected safe relative POSIX path`);
      }
      if (!isTupleOfFiniteNumbers(mod.position, 3)) {
        errors.push(`${p}.position: expected [number, number, number]`);
      }
      if (mod.rotationQuat !== undefined && !isTupleOfFiniteNumbers(mod.rotationQuat, 4)) {
        errors.push(`${p}.rotationQuat: expected [number, number, number, number]`);
      }
      if (mod.rotationEuler !== undefined && !isTupleOfFiniteNumbers(mod.rotationEuler, 3)) {
        errors.push(`${p}.rotationEuler: expected [number, number, number]`);
      }
      if (mod.scale !== undefined) {
        const validScalar = isFiniteNumber(mod.scale);
        const validVec = isTupleOfFiniteNumbers(mod.scale, 3);
        if (!validScalar && !validVec) {
          errors.push(`${p}.scale: expected finite number or [number, number, number]`);
        }
      }
      if (mod.lod !== undefined && !isNonEmptyString(mod.lod)) {
        errors.push(`${p}.lod: expected non-empty string`);
      }
      if (mod.category !== undefined && !isNonEmptyString(mod.category)) {
        errors.push(`${p}.category: expected non-empty string`);
      }
      if (mod.nearPath !== undefined && !isSafeRelativePath(mod.nearPath)) {
        errors.push(`${p}.nearPath: expected safe relative POSIX path`);
      }
      if (mod.lodPaths !== undefined) {
        if (!isPlainObject(mod.lodPaths)) {
          errors.push(`${p}.lodPaths: expected object`);
        } else {
          const validLodKeys = new Set(['far', 'mid', 'full']);
          for (const [key, val] of Object.entries(mod.lodPaths)) {
            if (!validLodKeys.has(key)) {
              errors.push(`${p}.lodPaths.${key}: unexpected LOD key (expected far, mid, or full)`);
            } else if (val !== undefined && !isSafeRelativePath(val)) {
              errors.push(`${p}.lodPaths.${key}: expected safe relative POSIX path`);
            }
          }
        }
      }
      if (mod.boundingSphere !== undefined) {
        validateBoundingSphere(mod.boundingSphere, `${p}.boundingSphere`, errors);
      }
    });
  }

  if (data.boundingSphere !== undefined) {
    validateBoundingSphere(data.boundingSphere, 'manifest.boundingSphere', errors);
  }

  return { valid: errors.length === 0, errors };
}

function validateBoundingSphere(value, label, errors) {
  if (isTupleOfFiniteNumbers(value, 4)) {
    if (value[3] < 0) errors.push(`${label}[3]: radius must be >= 0`);
    return;
  }
  if (isPlainObject(value)) {
    if (!isTupleOfFiniteNumbers(value.center, 3)) {
      errors.push(`${label}.center: expected [number, number, number]`);
    }
    if (!isFiniteNumber(value.radius) || value.radius < 0) {
      errors.push(`${label}.radius: expected finite number >= 0`);
    }
    return;
  }
  errors.push(`${label}: expected { center, radius } or [x, y, z, r]`);
}

const TERRAIN_ASSET_KEY_RE =
  /(path|file|bin|json|url|tex|clim|ddn|albedo|normal|rough|gloss|height|mask)$/i;

/**
 * Checks whether an object key inside `terrain/index.json` (`ecos`/`gtex`)
 * holds a terrain asset file reference that should be validated and hashed.
 */
export function isTerrainAssetKey(key) {
  return TERRAIN_ASSET_KEY_RE.test(key);
}

function validateAssetMap(mapObj, label, errors) {
  if (!isPlainObject(mapObj)) {
    errors.push(`${label}: expected object`);
    return;
  }
  for (const [key, val] of Object.entries(mapObj)) {
    if (typeof val === 'string') {
      if (!isSafeRelativePath(val)) {
        errors.push(`${label}.${key}: expected safe relative POSIX path`);
      }
    } else if (isPlainObject(val)) {
      for (const [subKey, subVal] of Object.entries(val)) {
        if (isTerrainAssetKey(subKey) && !isSafeRelativePath(subVal)) {
          errors.push(`${label}.${key}.${subKey}: expected safe relative POSIX path`);
        }
      }
    } else {
      errors.push(`${label}.${key}: expected safe relative path string or object`);
    }
  }
}

/**
 * Validates `terrain/index.json` (`TerrainPackIndex`).
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateTerrainIndex(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['terrainIndex: expected JSON object'] };
  }
  if (!isPlainObject(data.bodies)) {
    errors.push('terrainIndex.bodies: expected object map');
  } else {
    for (const [bodyId, entry] of Object.entries(data.bodies)) {
      const p = `terrainIndex.bodies.${bodyId}`;
      if (!isPlainObject(entry)) {
        errors.push(`${p}: expected object`);
        continue;
      }
      if (!isFiniteNumber(entry.radius) || entry.radius <= 0) {
        errors.push(`${p}.radius: expected finite number > 0`);
      }
      if (!Number.isInteger(entry.k0) || entry.k0 < 0) {
        errors.push(`${p}.k0: expected integer >= 0`);
      }
      if (entry.hemi !== undefined && typeof entry.hemi !== 'boolean') {
        errors.push(`${p}.hemi: expected boolean`);
      }
      if (entry.ecoBytes !== undefined && (!isFiniteNumber(entry.ecoBytes) || entry.ecoBytes < 0)) {
        errors.push(`${p}.ecoBytes: expected finite number >= 0`);
      }
      if (!isSafeRelativePath(entry.json)) {
        errors.push(`${p}.json: expected safe relative POSIX path`);
      }
      if (!isSafeRelativePath(entry.bin)) {
        errors.push(`${p}.bin: expected safe relative POSIX path`);
      }
      if (entry.ocean !== undefined) {
        if (!isPlainObject(entry.ocean)) {
          errors.push(`${p}.ocean: expected object`);
        } else {
          const o = entry.ocean;
          if (!isFiniteNumber(o.level)) {
            errors.push(`${p}.ocean.level: expected finite number`);
          }
          if (o.frozen !== undefined && typeof o.frozen !== 'boolean') {
            errors.push(`${p}.ocean.frozen: expected boolean`);
          }
          if (
            o.color !== undefined &&
            !isNonEmptyString(o.color) &&
            !isTupleOfFiniteNumbers(o.color, 3) &&
            !isTupleOfFiniteNumbers(o.color, 4)
          ) {
            errors.push(`${p}.ocean.color: expected string or RGB(A) number tuple`);
          }
          if (
            o.shoreColor !== undefined &&
            !isNonEmptyString(o.shoreColor) &&
            !isTupleOfFiniteNumbers(o.shoreColor, 3) &&
            !isTupleOfFiniteNumbers(o.shoreColor, 4)
          ) {
            errors.push(`${p}.ocean.shoreColor: expected string or RGB(A) number tuple`);
          }
          if (o.shoreFalloff !== undefined && !isFiniteNumber(o.shoreFalloff)) {
            errors.push(`${p}.ocean.shoreFalloff: expected finite number`);
          }
          if (
            o.fog !== undefined &&
            !isFiniteNumber(o.fog) &&
            !isTupleOfFiniteNumbers(o.fog, 3) &&
            !isPlainObject(o.fog)
          ) {
            errors.push(`${p}.ocean.fog: expected number, [r,g,b], or object`);
          }
        }
      }
    }
  }
  if (data.ecos !== undefined) {
    validateAssetMap(data.ecos, 'terrainIndex.ecos', errors);
  }
  if (data.gtex !== undefined) {
    validateAssetMap(data.gtex, 'terrainIndex.gtex', errors);
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validates `planets/atmo.json` (`PlanetAtmoConfig`).
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePlanetAtmo(data) {
  const errors = [];
  if (!isPlainObject(data)) {
    return { valid: false, errors: ['atmo: expected JSON object'] };
  }
  if (!isPlainObject(data.bodies)) {
    errors.push('atmo.bodies: expected object map');
    return { valid: false, errors };
  }

  const checkBeta = (val, label) => {
    if (!isFiniteNumber(val) && !isTupleOfFiniteNumbers(val, 3)) {
      errors.push(`${label}: expected finite number or [r, g, b]`);
    }
  };

  for (const [bodyId, entry] of Object.entries(data.bodies)) {
    const p = `atmo.bodies.${bodyId}`;
    if (!isPlainObject(entry)) {
      errors.push(`${p}: expected object`);
      continue;
    }
    if (!isFiniteNumber(entry.atmoHeightKm) || entry.atmoHeightKm < 0) {
      errors.push(`${p}.atmoHeightKm: expected finite number >= 0`);
    }
    if (!isPlainObject(entry.rayleigh)) {
      errors.push(`${p}.rayleigh: expected object`);
    } else {
      if (!isFiniteNumber(entry.rayleigh.heightScale)) {
        errors.push(`${p}.rayleigh.heightScale: expected finite number`);
      }
      checkBeta(entry.rayleigh.beta, `${p}.rayleigh.beta`);
    }
    if (!isPlainObject(entry.mie)) {
      errors.push(`${p}.mie: expected object`);
    } else {
      if (!isFiniteNumber(entry.mie.heightScale)) {
        errors.push(`${p}.mie.heightScale: expected finite number`);
      }
      checkBeta(entry.mie.beta, `${p}.mie.beta`);
      if (entry.mie.g !== undefined && !isFiniteNumber(entry.mie.g)) {
        errors.push(`${p}.mie.g: expected finite number`);
      }
    }
    if (entry.absorption !== undefined) {
      if (!isPlainObject(entry.absorption)) {
        errors.push(`${p}.absorption: expected object`);
      } else {
        if (!isFiniteNumber(entry.absorption.layerHeight)) {
          errors.push(`${p}.absorption.layerHeight: expected finite number`);
        }
        if (!isFiniteNumber(entry.absorption.layerThickness)) {
          errors.push(`${p}.absorption.layerThickness: expected finite number`);
        }
        checkBeta(entry.absorption.beta, `${p}.absorption.beta`);
      }
    }
    if (
      entry.sunDisc !== undefined &&
      !isFiniteNumber(entry.sunDisc) &&
      typeof entry.sunDisc !== 'boolean' &&
      !isPlainObject(entry.sunDisc)
    ) {
      errors.push(`${p}.sunDisc: expected number, boolean, or object`);
    }
    if (
      entry.nightSky !== undefined &&
      !isFiniteNumber(entry.nightSky) &&
      !isTupleOfFiniteNumbers(entry.nightSky, 3) &&
      !isPlainObject(entry.nightSky)
    ) {
      errors.push(`${p}.nightSky: expected number, [r, g, b], or object`);
    }
    if (
      entry.sunLin !== undefined &&
      !isFiniteNumber(entry.sunLin) &&
      !isTupleOfFiniteNumbers(entry.sunLin, 3)
    ) {
      errors.push(`${p}.sunLin: expected finite number or [r, g, b]`);
    }
    if (entry.radiusKm !== undefined && (!isFiniteNumber(entry.radiusKm) || entry.radiusKm <= 0)) {
      errors.push(`${p}.radiusKm: expected finite number > 0`);
    }
  }

  return { valid: errors.length === 0, errors };
}
