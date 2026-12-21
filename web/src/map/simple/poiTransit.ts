import * as THREE from 'three';

export type Vec3Tuple = [number, number, number];

export interface TransitLine {
  name: string;
  closed: boolean;
  points: Vec3Tuple[];
}

export interface TransitStop {
  name: string;
  id?: string;
  position: Vec3Tuple;
  radius?: number;
}

export interface PoiTransitData {
  referenceFrame?: string;
  lines: TransitLine[];
  stops: TransitStop[];
}

/** Tube radius in meters so the guideway stays crisp from 10–25 km. */
export const TRANSIT_TUBE_RADIUS_METERS = 20;

const TRANSIT_LINE_STYLES = [
  { color: 0x5cd6e8, opacity: 0.78 },
  { color: 0x7ca7c9, opacity: 0.68 },
] as const;

/** Star Citizen Z-up meters -> Three.js Y-up meters. */
export function scZUpToThreeYUp(p: Vec3Tuple): Vec3Tuple {
  return [p[0], p[2], -p[1]];
}

/** Derives `<assetBaseUrl>/<poiDir>/transit.json` from a POI manifest path. */
export function resolvePoiTransitUrl(assetBaseUrl: string, manifestPath: string): string {
  const base = assetBaseUrl.replace(/\/+$/, '');
  const clean = manifestPath.replace(/^\/+/, '');
  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx) : '';
  return dir ? `${base}/${dir}/transit.json` : `${base}/transit.json`;
}

function isFiniteVec3(v: unknown): v is Vec3Tuple {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

export function isValidPoiTransitData(value: unknown): value is PoiTransitData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.lines) || !Array.isArray(candidate.stops)) return false;
  for (const line of candidate.lines) {
    if (!line || typeof line !== 'object') return false;
    const l = line as Record<string, unknown>;
    if (!Array.isArray(l.points) || l.points.length < 2) return false;
    if (!l.points.every(isFiniteVec3)) return false;
  }
  for (const stop of candidate.stops) {
    if (!stop || typeof stop !== 'object') return false;
    const s = stop as Record<string, unknown>;
    if (!isFiniteVec3(s.position)) return false;
  }
  return true;
}

/**
 * Builds a Three.js group representing transit guideway splines and station markers
 * in the POI's local rigid frame (Three.js Y-up meters).
 */
export function buildPoiTransitGroup(data: PoiTransitData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'poi-transit';
  group.userData.__orbTerrainMesh = true;

  for (let i = 0; i < data.lines.length; i += 1) {
    const line = data.lines[i];
    if (line.points.length < 2) continue;
    const pts = line.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(pts, Boolean(line.closed), 'catmullrom', 0.25);
    const tubularSegments = Math.min(720, Math.max(64, pts.length * 3));
    const geometry = new THREE.TubeGeometry(
      curve,
      tubularSegments,
      TRANSIT_TUBE_RADIUS_METERS,
      6,
      Boolean(line.closed),
    );
    const style = TRANSIT_LINE_STYLES[i % TRANSIT_LINE_STYLES.length];
    const material = new THREE.MeshBasicMaterial({
      color: style.color,
      transparent: true,
      opacity: style.opacity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `transit-line:${line.name || i}`;
    mesh.renderOrder = 2;
    mesh.userData.__orbTerrainMesh = true;
    group.add(mesh);
  }

  for (const stop of data.stops) {
    const radius = Math.max(38, Math.min(55, (stop.radius ?? 36) * 1.2));
    const geometry = new THREE.SphereGeometry(radius, 12, 10);
    const material = new THREE.MeshBasicMaterial({
      color: 0xb8f0fa,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const marker = new THREE.Mesh(geometry, material);
    marker.name = `transit-stop:${stop.name}`;
    marker.position.set(stop.position[0], stop.position[1], stop.position[2]);
    marker.renderOrder = 3;
    marker.userData.__orbTerrainMesh = true;
    group.add(marker);
  }

  return group;
}
