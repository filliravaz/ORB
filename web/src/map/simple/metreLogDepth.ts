import * as THREE from 'three';

/**
 * The star map draws 1 unit = 1,000 km. three.js writes log2(1 + w), which at city distances is
 * linear and separates surfaces only about a metre apart, so decks flicker through each other.
 * Counting w in metres first makes the depth logarithmic there (sub-millimetre at 200 m).
 * The divisor is log2 of the camera's far plane in metres, rounded up: log2(5e12) = 42.2.
 */
export function enableMetreLogDepth(): void {
  THREE.ShaderChunk.logdepthbuf_vertex = THREE.ShaderChunk.logdepthbuf_vertex.replace(
    '1.0 + gl_Position.w;',
    '1.0 + gl_Position.w * 1.0e6;',
  );
  THREE.ShaderChunk.logdepthbuf_fragment = THREE.ShaderChunk.logdepthbuf_fragment.replace(
    'log2( vFragDepth ) * logDepthBufFC * 0.5',
    'log2( vFragDepth ) / 43.0',
  );
}

/** Three depth steps of the 24-bit buffer: about 1 mm at 200 m. */
const PRIORITY_STEP = 2e-7;

/**
 * The game lays trims and decals exactly on top of floors and walls. Coincident surfaces flicker
 * whatever the depth precision, so each material gets its own fixed step towards the camera.
 * polygonOffset cannot do this: it is ignored once the shader writes gl_FragDepth.
 */
export function separateCoplanar(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const { material } = obj as THREE.Mesh;
    for (const m of [material ?? []].flat()) {
      let hash = 0;
      for (const c of m.name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
      // Cut-out and decal materials always win over the solid surface under them.
      const bias = PRIORITY_STEP * ((hash % 8) + (m.alphaTest > 0 || /decal/i.test(m.name) ? 8 : 0));
      m.userData.__orbDepthBias = bias;
      m.onBeforeCompile = (shader) => {
        shader.uniforms.orbDepthBias = { value: bias };
        shader.fragmentShader = `uniform float orbDepthBias;\n${shader.fragmentShader.replace(
          '#include <logdepthbuf_fragment>',
          '#include <logdepthbuf_fragment>\n#ifdef USE_LOGARITHMIC_DEPTH_BUFFER\ngl_FragDepth -= orbDepthBias;\n#endif',
        )}`;
      };
    }
  });
}
