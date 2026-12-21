export type Vec3Tuple = [number, number, number];

export interface RecenterResult {
  recentered: boolean;
  delta: Vec3Tuple;
}

/**
 * Authoritative float64 world-space camera position paired with a floating
 * render origin so Three.js only ever receives small float32 coordinates.
 */
export class FloatingOriginCamera {
  private worldPos: Vec3Tuple;
  private origin: Vec3Tuple;

  constructor(
    initialWorldPos: readonly [number, number, number] = [0, 0, 0],
    initialOrigin: readonly [number, number, number] = [0, 0, 0],
  ) {
    this.worldPos = [initialWorldPos[0], initialWorldPos[1], initialWorldPos[2]];
    this.origin = [initialOrigin[0], initialOrigin[1], initialOrigin[2]];
  }

  public get worldPosition(): readonly [number, number, number] {
    return this.worldPos;
  }

  public get renderOrigin(): readonly [number, number, number] {
    return this.origin;
  }

  public setWorldPosition(x: number, y: number, z: number): void {
    this.worldPos[0] = x;
    this.worldPos[1] = y;
    this.worldPos[2] = z;
  }

  /**
   * Shifts the render origin to the current world position when the camera
   * drifts further than `thresholdMeters` from the origin.
   */
  public recenterIfNeeded(thresholdMeters = 1000): RecenterResult {
    const dx = this.worldPos[0] - this.origin[0];
    const dy = this.worldPos[1] - this.origin[1];
    const dz = this.worldPos[2] - this.origin[2];

    if (Math.hypot(dx, dy, dz) <= thresholdMeters) {
      return { recentered: false, delta: [0, 0, 0] };
    }

    this.origin[0] = this.worldPos[0];
    this.origin[1] = this.worldPos[1];
    this.origin[2] = this.worldPos[2];
    return { recentered: true, delta: [dx, dy, dz] };
  }

  public toRenderSpace(
    worldPos: readonly [number, number, number],
    out?: Vec3Tuple,
  ): Vec3Tuple {
    const x = worldPos[0] - this.origin[0];
    const y = worldPos[1] - this.origin[1];
    const z = worldPos[2] - this.origin[2];
    if (out) {
      out[0] = x;
      out[1] = y;
      out[2] = z;
      return out;
    }
    return [x, y, z];
  }

  public toWorldSpace(
    renderPos: readonly [number, number, number],
    out?: Vec3Tuple,
  ): Vec3Tuple {
    const x = renderPos[0] + this.origin[0];
    const y = renderPos[1] + this.origin[1];
    const z = renderPos[2] + this.origin[2];
    if (out) {
      out[0] = x;
      out[1] = y;
      out[2] = z;
      return out;
    }
    return [x, y, z];
  }
}
