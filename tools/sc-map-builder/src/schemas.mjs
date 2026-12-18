/**
 * Runtime schema validators for ORB `map-assets/` pack files.
 * Kept strictly in sync with `web/src/types/assets.ts` and the extended
 * metadata consumed by `ReferenceFrameResolver.ts`, `CelestialLayer.ts`,
 * and `PoiAssetLoader.ts`.
 */

export const VALID_TIERS = new Set(['universe', 'planets', 'pois']);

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
  if (data.tiers !== undefined) {
    if (!Array.isArray(data.tiers)) {
      errors.push('catalog.tiers: expected string[]');
    } else {
      data.tiers.forEach((tier, i) => {
        if (typeof tier !== 'string' || !VALID_TIERS.has(tier)) {
          errors.push(`catalog.tiers[${i}]: expected one of universe, planets, pois`);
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
      if (!isSafeRelativePath(poi.path)) {
        errors.push(`${p}.path: expected safe relative POSIX path`);
      }
      if (poi.category !== undefined && !isNonEmptyString(poi.category)) {
        errors.push(`${p}.category: expected non-empty string`);
      }
      if (poi.hasDetailedModel !== undefined && typeof poi.hasDetailedModel !== 'boolean') {
        errors.push(`${p}.hasDetailedModel: expected boolean`);
      }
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
    });
  }

  return { valid: errors.length === 0, errors };
}
