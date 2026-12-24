/**
 * Recursive placement of a location's object-container tree.
 *
 * A POI root `.socpak` lists its children (`<Child external="1">`); children list
 * their own children (landing pads hold cargo pads, cargo pads hold freight
 * elevators, ...). Each level is placed relative to its parent, so the world
 * transform of a node is the product of every ancestor's local transform.
 *
 * Positions are Y-up `{x,y,z}` and quaternions `[x,y,z,w]`, the frame produced by
 * export-city's parseScPos / parseScRotToThreeQuat. That conversion is a proper
 * rotation, so composing in this frame equals composing in Star Citizen space.
 *
 * Every child reference the walk meets is either accepted (placed) or listed in
 * `skipped` with a reason, so callers can check that nothing vanished silently.
 * Containers rejected by the filter are skipped but still walked, so their exterior
 * children are not lost.
 */

const IDENTITY_Q = [0, 0, 0, 1];

/** Hamilton product a*b for quaternions [x,y,z,w]. */
export function quatMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Rotates vector v = [x,y,z] by unit quaternion q = [x,y,z,w]. */
export function quatRotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** World transform of `local` (position {x,y,z}, rotationQuat) placed inside `parent`. */
export function composeFrame(parent, local) {
  const pos = [local.position.x, local.position.y, local.position.z];
  const rotated = quatRotate(parent.rotationQuat, pos);
  return {
    position: {
      x: parent.position.x + rotated[0],
      y: parent.position.y + rotated[1],
      z: parent.position.z + rotated[2],
    },
    rotationQuat: quatMul(parent.rotationQuat, local.rotationQuat),
  };
}

export const IDENTITY_FRAME = { position: { x: 0, y: 0, z: 0 }, rotationQuat: IDENTITY_Q };

/** Reasons a placement may be left out. `expected` ones are deliberate filters. */
export const EXPECTED_SKIP_REASONS = new Set(['filter', 'cycle', 'max-depth', 'max-modules']);

/**
 * Expands the container tree below a root.
 *
 * @param {object} args
 * @param {Array} args.rootRefs  children of the root, in the root frame (parseCityChildRefs output)
 * @param {(name: string) => Promise<Array|null>} args.loadChildRefs  child refs of a container,
 *        or null when its XML cannot be read
 * @param {(name: string) => boolean} args.isExterior  filter applied to every child
 * @param {number} [args.maxDepth=8]
 * @returns {Promise<{ placements: Array, skipped: Array, warnings: Array, sourceRefs: number }>}
 *   placements: accepted refs with world `position` / `rotationQuat` and `depth`
 *   skipped:    { name, socpakFilename, depth, reason }
 *   warnings:   { name, reason } for containers whose child list could not be read
 */
export async function expandContainerTree({ rootRefs, loadChildRefs, isExterior, maxDepth = 8 }) {
  const placements = [];
  const skipped = [];
  const warnings = [];
  let sourceRefs = 0;

  const queue = rootRefs.map((ref) => ({ ref, parent: IDENTITY_FRAME, depth: 1, ancestors: [] }));
  for (let i = 0; i < queue.length; i++) {
    const { ref, parent, depth, ancestors } = queue[i];
    sourceRefs++;
    const key = ref.socpakFilename.toLowerCase();
    const base = { name: ref.name, socpakFilename: ref.socpakFilename, depth };

    const world = composeFrame(parent, { position: ref.position, rotationQuat: ref.rotationQuat });
    if (ancestors.includes(key) || depth > maxDepth) {
      skipped.push({ ...base, reason: ancestors.includes(key) ? 'cycle' : 'max-depth' });
      continue;
    }
    // A container the filter rejects is not placed itself, but it can still list exterior
    // children (an interior container may hold an airlock), so its children are explored.
    if (isExterior(ref.name)) {
      placements.push({ ...ref, depth, position: world.position, rotationQuat: world.rotationQuat });
    } else {
      skipped.push({ ...base, reason: 'filter' });
    }

    const children = await loadChildRefs(ref.name);
    if (!children) {
      warnings.push({ name: ref.name, reason: 'xml-unreadable' });
      continue;
    }
    for (const child of children) {
      queue.push({ ref: child, parent: world, depth: depth + 1, ancestors: [...ancestors, key] });
    }
  }

  return { placements, skipped, warnings, sourceRefs };
}
