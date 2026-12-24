/**
 * Lifts and safety volumes of a location, read from its object container tree.
 *
 * Entities live in each container's .soc (embedded CryXmlB); child containers are
 * listed in its .xml. Everything here is computed in Star Citizen space (Z-up,
 * quaternions w,x,y,z) and converted to the manifest frame (Y-up) by the caller.
 */
import { findCryXml, openSocpak, walk } from './socpak.mjs';

const IDENTITY = { p: [0, 0, 0], q: [1, 0, 0, 0] };
const nums = (s, fallback) => (s ? s.split(',').map(Number) : fallback);

export function mulQuat([aw, ax, ay, az], [bw, bx, by, bz]) {
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

export function rotate(q, v) {
  const len = Math.hypot(...q) || 1;
  const [w, x, y, z] = q.map((c) => c / len);
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}

/** Child frame `local` placed inside `parent`. */
export function compose(parent, local) {
  const r = rotate(parent.q, local.p);
  return { p: parent.p.map((c, i) => c + r[i]), q: mulQuat(parent.q, local.q) };
}

const frameOf = (attrs, posKey = 'Pos', rotKey = 'Rotate') => ({
  p: nums(attrs[posKey], [0, 0, 0]),
  q: nums(attrs[rotKey], [1, 0, 0, 0]),
});

/** `<Child>` elements of a container XML as a tree of { name, p, q, children }. */
export function parseChildTree(xml) {
  const root = { children: [] };
  const stack = [root];
  for (const m of xml.matchAll(/<Child\s([^>]*?)(\/?)>|<\/Child>/g)) {
    if (m[1] === undefined) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = Object.fromEntries([...m[1].matchAll(/([\w:.-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
    const node = { name: (attrs.name || '').replace(/&amp;/g, '&').replace(/\\/g, '/'), ...frameOf(attrs, 'pos', 'rot'), children: [] };
    stack[stack.length - 1].children.push(node);
    if (!m[2]) stack.push(node);
  }
  return root.children;
}

// ---------- areas ----------

/** Local-space volumes of an area entity: { shape, center, radius | half, points?, approx? }. */
export function areaVolumes(entity) {
  const comp = entity.children.find((c) => /^Area\w*Component$/.test(c.tag));
  if (!comp) return [];
  const out = [];
  for (const seg of comp.children.filter((c) => c.tag === 'Segment')) {
    const a = seg.attrs;
    const t = /Q\s*:\s*([^|]+)\|\s*T\s*:\s*(.+)/.exec(a.transform_ls || '');
    const local = t ? { q: nums(t[1].trim()), p: nums(t[2].trim()) } : IDENTITY;
    if (a.Type === 'Sphere' && Number(a.SphereRadius) > 0) {
      out.push({ shape: 'sphere', frame: local, radius: Number(a.SphereRadius) });
      continue;
    }
    let lo;
    let hi;
    let points;
    if (a.Type === 'Box' && a.BoxMin && a.BoxMax) {
      lo = nums(a.BoxMin);
      hi = nums(a.BoxMax);
    } else if (a.Type === 'Shape') {
      points = [...walk(seg)].filter((n) => n.tag === 'Point').map((n) => nums(n.attrs.Pos));
      const height = Number(a.Height);
      if (points.length < 3 || !(height > 0)) continue;
      lo = [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i])));
      hi = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i])));
      hi[2] += height;
    } else continue;
    const half = lo.map((v, i) => (hi[i] - v) / 2);
    if (half.some((h) => !(h > 0))) continue;
    // A polygon that does not fill its bounding rectangle is only approximated by the box.
    let approx = false;
    if (points) {
      const area = Math.abs(points.reduce((s, p, i) => {
        const n = points[(i + 1) % points.length];
        return s + p[0] * n[1] - n[0] * p[1];
      }, 0)) / 2;
      approx = area < 0.98 * 4 * half[0] * half[1];
    }
    out.push({ shape: 'box', frame: compose(local, { p: lo.map((v, i) => v + half[i]), q: [1, 0, 0, 0] }), half, approx });
  }
  return out;
}

const RESTRICTED_RE = /^RestrictedArea/;

/** kind/source for a zone owner entity, or null when it restricts nothing. */
export function classifyOwner(owner) {
  const cls = owner.attrs.EntityClass;
  if (cls === 'GreenZone') return { kind: 'armistice', source: 'greenzone' };
  if (cls === 'TrespassArea') return { kind: 'restricted', source: 'trespass' };
  if (!RESTRICTED_RE.test(cls || '')) return null;
  const all = [...walk(owner)];
  const state = all.find((n) => n.attrs.__type === 'RestrictedAreaComponentParams')?.attrs.state;
  if (state === 'Allow') return null;
  const kill = all.some(
    (n) =>
      n.attrs.killPatch === '1' ||
      (n.attrs.__type === 'RestrictedAreaKillParams' && (n.attrs.killActorsOnFoot === '1' || n.attrs.killShips === '1')),
  );
  if (kill) return { kind: 'kill', source: 'restricted-area' };
  return { kind: 'restricted', source: state === 'Despawn' ? 'despawn' : 'restricted-area' };
}

const LIFT_CARRIAGE_RE = /(elev|lift|a18_util)[^/]*\.socpak$/i;

const tagsOf = (e) => e.children.filter((c) => c.tag === 'Tags').flatMap((c) => c.children.map((t) => t.attrs.TagId));

/**
 * Transit-gateway lifts (Area18): a TransportManager serves the TransportDestinations,
 * possibly in other containers, that carry its required tags. Trains use the same system.
 */
export function pairTransports(managers, destinations) {
  return managers.flatMap((m) => {
    const stops = destinations
      .filter((d) => m.tags.length && m.tags.every((t) => d.tags.includes(t)))
      // Same tags are reused by copies of a building; only take stops the manager reaches.
      .filter((d) => Math.hypot(...d.p.map((v, i) => v - m.p[i])) <= Math.max(m.reach, 500))
      .map((d) => d.p);
    return stops.length ? [{ name: m.name, cargo: false, stops }] : [];
  });
}

/** Lifts and volumes of one container's entities, in that container's frame. */
export function readEntities(entities) {
  const byGuid = new Map(entities.map((e) => [e.attrs.EntityCryGUID, e]));
  const lifts = [];
  const zones = [];
  const zonedOwners = new Set();
  const managers = [];
  const destinations = [];

  const addZone = (areaEntity, owner, volume) => {
    const cls = classifyOwner(owner);
    if (!cls) return;
    zones.push({
      ...cls,
      name: owner.attrs.Name,
      shape: volume.shape,
      frame: compose(frameOf(areaEntity.attrs), volume.frame),
      radius: volume.radius,
      half: volume.half,
      approx: volume.approx,
    });
  };

  for (const e of entities) {
    const volumes = areaVolumes(e);
    if (volumes.length) {
      // An area entity lists the entities that use it; a RestrictedArea carries its own.
      const owners = new Set(
        e.children
          .flatMap((c) => [...walk(c)])
          .filter((n) => n.tag === 'Entity')
          .map((n) => byGuid.get(n.attrs.EntityCryGUID))
          .filter(Boolean),
      );
      if (RESTRICTED_RE.test(e.attrs.EntityClass)) owners.add(e);
      for (const owner of owners) {
        for (const v of volumes) addZone(e, owner, v);
        zonedOwners.add(owner);
      }
    }
  }

  for (const e of entities) {
    // GreenZones without a linked area carry their radius on the entity itself.
    if (e.attrs.EntityClass === 'GreenZone' && !zonedOwners.has(e) && Number(e.attrs.Radius) > 0) {
      addZone(e, e, { shape: 'sphere', frame: IDENTITY, radius: Number(e.attrs.Radius) });
    }
    const cls = e.attrs.EntityClass;
    if (cls === 'LoadingPlatformManager') {
      lifts.push({ name: e.attrs.Name, cargo: true, stops: [frameOf(e.attrs).p] });
    } else if (cls === 'TransportDestination') {
      destinations.push({ p: frameOf(e.attrs).p, tags: tagsOf(e) });
    } else if (cls === 'TransportManager' && !/train/i.test(e.attrs.Name)) {
      const filter = [...walk(e)].find((n) => n.tag === 'positiveTags');
      const tags = filter ? [...walk(filter)].map((n) => n.attrs.value).filter(Boolean) : [];
      managers.push({ name: e.attrs.Name, p: frameOf(e.attrs).p, reach: Number(e.attrs.Radius) || 0, tags });
    }
    if (cls !== 'TransitManager') continue;
    const all = [...walk(e)];
    const carriage = all.find((n) => n.tag === 'carriageInterior')?.attrs.path || '';
    if (!LIFT_CARRIAGE_RE.test(carriage) || /background/i.test(e.attrs.Name)) continue;
    const manager = frameOf(e.attrs);
    const stops = all
      .filter((n) => n.tag === 'Destination' && n.attrs.destinationPos && n.attrs.enabled !== 'false')
      .map((n) => compose(manager, { p: nums(n.attrs.destinationPos), q: [1, 0, 0, 0] }).p);
    if (stops.length) lifts.push({ name: e.attrs.Name, cargo: /cargo|freight/i.test(`${carriage} ${e.attrs.Name}`), stops });
  }
  return { lifts, zones, managers, destinations };
}

// ---------- container tree ----------

export function readContainer(file) {
  const entries = openSocpak(file);
  const stem = file.replace(/\\/g, '/').split('/').pop().replace(/\.socpak$/i, '').toLowerCase();
  const entities = [];
  let children = [];
  for (const e of entries) {
    const name = e.name.toLowerCase();
    if (name.endsWith('.soc') && !/(^|\/)(entdata|metadata)\//.test(name)) {
      for (const doc of findCryXml(e.data())) {
        for (const n of walk(doc)) if (n.tag === 'Entity' && n.attrs.EntityClass) entities.push(n);
      }
    } else if (name === `${stem}.xml`) {
      children = parseChildTree(e.data().toString('utf8'));
    }
  }
  return { ...readEntities(entities), children };
}

/** Flattens `<Child>` trees into [{ name, frame }] relative to the listing container. */
function flatten(nodes, parent = IDENTITY, out = []) {
  for (const n of nodes) {
    const frame = compose(parent, n);
    if (n.name) out.push({ name: n.name, frame });
    flatten(n.children, frame, out);
  }
  return out;
}

/**
 * Walks the tree under `rootName`. `resolve(name)` returns a local file or null;
 * `fetch(names)` is called first with each level's containers so they can be extracted.
 */
export async function collectTree(rootName, { resolve, fetch = async () => {}, read = readContainer }) {
  const lifts = [];
  const zones = [];
  const managers = [];
  const destinations = [];
  const missing = new Set();
  const failed = new Set();
  const cache = new Map();
  const placed = new Set();
  let level = [{ name: rootName, frame: IDENTITY, ancestors: [] }];
  while (level.length) {
    await fetch([...new Set(level.map((c) => c.name))]);
    const next = [];
    for (const item of level) {
      const key = item.name.toLowerCase();
      const at = `${key}@${item.frame.p.map((v) => v.toFixed(1))}`;
      if (placed.has(at) || item.ancestors.includes(key)) continue;
      placed.add(at);
      if (!cache.has(key)) {
        const file = resolve(item.name);
        if (!file) missing.add(item.name);
        let data = null;
        if (file) {
          try {
            data = read(file);
          } catch (err) {
            failed.add(`${item.name}: ${err.message}`);
          }
        }
        cache.set(key, data);
      }
      const data = cache.get(key);
      if (!data) continue;
      for (const l of data.lifts) lifts.push({ ...l, stops: l.stops.map((p) => compose(item.frame, { p, q: [1, 0, 0, 0] }).p) });
      for (const m of data.managers ?? []) managers.push({ ...m, p: compose(item.frame, { p: m.p, q: [1, 0, 0, 0] }).p });
      for (const d of data.destinations ?? []) destinations.push({ ...d, p: compose(item.frame, { p: d.p, q: [1, 0, 0, 0] }).p });
      for (const z of data.zones) zones.push({ ...z, frame: compose(item.frame, z.frame) });
      const ancestors = [...item.ancestors, key];
      for (const c of flatten(data.children)) next.push({ name: c.name, frame: compose(item.frame, c.frame), ancestors });
    }
    level = next;
  }
  lifts.push(...pairTransports(managers, destinations));
  return { lifts, zones, containers: cache.size, missing: [...missing], failed: [...failed] };
}
