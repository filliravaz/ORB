import * as THREE from 'three';

const SEGMENTS = 128;
const COS = new Float64Array(SEGMENTS);
const SIN = new Float64Array(SEGMENTS);
for (let i = 0; i < SEGMENTS; i++) {
  COS[i] = Math.cos((i / SEGMENTS) * Math.PI * 2);
  SIN[i] = Math.sin((i / SEGMENTS) * Math.PI * 2);
}

/**
 * Horizontal circles drawn with one call. Vertices are recomputed relative to the camera in double
 * precision every frame: a couple of thousand of them, and it stays exact at any zoom.
 */
export class CircleBatch {
  public readonly line: THREE.LineSegments;
  private readonly positions: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;

  constructor(circles: readonly { color: THREE.Color; opacity: number }[]) {
    const vertexCount = circles.length * SEGMENTS;
    this.positions = new Float32Array(vertexCount * 3);
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    const colors = new Float32Array(vertexCount * 4);
    const index = new Uint32Array(vertexCount * 2);
    circles.forEach(({ color, opacity }, c) => {
      const base = c * SEGMENTS;
      for (let i = 0; i < SEGMENTS; i++) {
        const v = base + i;
        colors.set([color.r, color.g, color.b, opacity], v * 4);
        index[v * 2] = v;
        index[v * 2 + 1] = base + ((i + 1) % SEGMENTS);
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    this.line = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }),
    );
    // The vertices follow the camera, so cached bounds would be wrong.
    this.line.frustumCulled = false;
  }

  /**
   * Places a circle: centre and radius in scene units relative to the camera. `startCos/startSin`
   * is the direction of the first vertex, so an orbit passes exactly through its body.
   */
  public setCircle(
    index: number,
    x: number,
    y: number,
    z: number,
    radius: number,
    startCos = 1,
    startSin = 0,
  ): void {
    const p = this.positions;
    let o = index * SEGMENTS * 3;
    for (let i = 0; i < SEGMENTS; i++) {
      p[o++] = x + (COS[i] * startCos - SIN[i] * startSin) * radius;
      p[o++] = y;
      p[o++] = z + (SIN[i] * startCos + COS[i] * startSin) * radius;
    }
  }

  public commit(): void {
    this.posAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.line.geometry.dispose();
    (this.line.material as THREE.Material).dispose();
  }
}
