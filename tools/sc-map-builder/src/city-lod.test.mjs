import assert from 'node:assert/strict';
import test from 'node:test';
import { Document } from '@gltf-transform/core';
import { containersOf, keptModules, modulesFromPlacements, fitTriangles, thinDocument } from './city-lod.mjs';

test('containersOf names each asset after its first placement, not a numbered repeat', () => {
  const got = containersOf([
    { assetPath: 'a.glb', id: 'rooftop-01-02' },
    { assetPath: 'a.glb', id: 'rooftop-01' },
    { assetPath: 'b.glb', id: 'dome-004-a' },
  ]);
  assert.deepEqual([...got], [['a.glb', 'rooftop-01'], ['b.glb', 'dome-004-a']]);
});

test('modulesFromPlacements numbers repeats and leaves out game-logic containers', () => {
  const at = (socpakFilename) => ({ socpakFilename, position: { x: 1, y: 2, z: 3 }, rotationQuat: [0, 0, 0, 1] });
  const got = modulesFromPlacements(
    [at('Hab_Floor.socpak'), at('generic_action_area.socpak'), at('newbab_iae.socpak'), at('Hab_Floor.socpak')],
    'landingZone',
  );
  assert.deepEqual(got.map((m) => m.id), ['hab-floor', 'hab-floor-02']);
  assert.deepEqual(got[0].position, [1, 2, 3]);
});

test('thinDocument drops what is too small and merges the rest', async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const material = doc.createMaterial('m');
  const scene = doc.createScene();
  const triangle = (size, x) => {
    const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', accessor('VEC3', new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0])))
      .setIndices(accessor('SCALAR', new Uint16Array([0, 1, 2])))
      .setMaterial(material);
    scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)).setTranslation([x, 0, 0]));
  };
  triangle(10, 0);
  triangle(10, 100);
  triangle(0.5, 200);
  triangle(5000, 0);
  doc.getRoot().listNodes().at(-1).setName('light_beam_plane');
  await thinDocument(doc, 3);
  const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
  assert.equal(prims.length, 1);
  assert.equal(prims[0].getIndices().getCount(), 6);
});

test('fitTriangles coarsens until the model fits the viewer budget', async () => {
  let reads = 0;
  const read = async () => {
    reads += 1;
    const doc = new Document();
    const buffer = doc.createBuffer();
    const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const scene = doc.createScene();
    // one small and one large triangle: the small one goes once the minimum size doubles past it
    for (const size of [3, 100]) {
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', accessor('VEC3', new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0])))
        .setIndices(accessor('SCALAR', new Uint16Array([0, 1, 2])));
      scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)).setTranslation([size * 2, 0, 0]));
    }
    return doc;
  };
  const doc = await fitTriangles(read, 2.5, 0.01, 1);
  const triangles = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()).reduce((s, p) => s + p.getIndices().getCount() / 3, 0);
  assert.equal(triangles, 1);
  assert.equal(reads, 2);
});

test('modulesFromPlacements keeps same-named containers from different folders apart', () => {
  const at = (name) => ({ name, socpakFilename: 'hab.socpak', position: { x: 0, y: 0, z: 0 }, rotationQuat: [0, 0, 0, 1] });
  const got = modulesFromPlacements([at('a/hab.socpak'), at('b/hab.socpak'), at('A/hab.socpak')], 'landingZone');
  assert.deepEqual(got.map((m) => m.assetPath), ['hab', 'hab~2', 'hab']);
  assert.deepEqual([...containersOf(got).values()], ['hab', 'hab-02']);
});

test('keptModules keeps the staged modules that a partial run did not export', () => {
  const staged = [{ id: 'dome', assetPath: 'old' }, { id: 'hab', assetPath: 'old' }];
  assert.deepEqual(keptModules(staged, [{ id: 'hab', assetPath: 'new' }]), [staged[0]]);
});
