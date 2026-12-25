import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { PoiDetailSwapper, pickNear, streamedPoiDetail } from './PoiDetailSwapper.ts';

const at = (id: string, x: number, triangles = 0) => ({
  id,
  triangles,
  box: new THREE.Box3(new THREE.Vector3(x, 0, 0), new THREE.Vector3(x + 10, 10, 10)),
});
const eye = new THREE.Vector3(0, 0, 0);

test('pickNear takes closest first within range and budget', () => {
  const list = [at('far', 2000), at('b', 200, 60), at('a', 50, 60), at('c', 300, 10)];
  assert.deepEqual(pickNear(list, eye, new Set(), 500, 100), ['a', 'c']);
});

test('pickNear keeps a shown model a little past the range', () => {
  const list = [at('a', 600)];
  assert.deepEqual(pickNear(list, eye, new Set(), 500), []);
  assert.deepEqual(pickNear(list, eye, new Set(['a']), 500), ['a']);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A swapper over two instances of one model, the first at the origin. */
function rig() {
  const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial(), 2);
  instanced.userData.__orbInstanceIds = ['a', 'b'];
  instanced.setMatrixAt(0, new THREE.Matrix4());
  instanced.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5000, 0, 0));
  const batch = new THREE.Group();
  batch.add(instanced);
  const scene = new Set<THREE.Group>();
  const swapper = new PoiDetailSwapper({
    load: async () => new THREE.Group(),
    add: (group) => scene.add(group),
    remove: (group) => scene.delete(group),
  });
  swapper.reset(new Map([['a', 'a.glb'], ['b', 'b.glb']]));
  swapper.register(batch);
  const scaleOf = (i: number) => {
    const matrix = new THREE.Matrix4();
    instanced.getMatrixAt(i, matrix);
    return matrix.elements[0];
  };
  return { swapper, scene, scaleOf };
}

test('the far instance hides while its near model shows and returns when the camera leaves', async () => {
  const { swapper, scene, scaleOf } = rig();
  swapper.update(eye, 1000);
  await tick();
  assert.equal(scene.size, 1);
  assert.deepEqual([scaleOf(0), scaleOf(1)], [0, 1]);

  swapper.update(new THREE.Vector3(0, 9000, 0), 2000);
  assert.equal(scene.size, 0);
  assert.equal(scaleOf(0), 1);
});

test('a load that finishes after a reset is dropped', async () => {
  const { swapper, scene, scaleOf } = rig();
  swapper.update(eye, 1000);
  swapper.reset();
  await tick();
  assert.equal(scene.size, 0);
  assert.equal(scaleOf(0), 1);
});

test('streamedPoiDetail puts the near model in its batch and releases it after leaving', async () => {
  const far = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  far.name = 'a';
  const batch = new THREE.Group().add(far);
  const released: string[] = [];
  const detail = streamedPoiDetail(
    { loadModule: async () => new THREE.Group(), releaseModule: (url) => released.push(url) },
    [{ id: 'a', assetPath: 'far.glb', nearPath: 'near.glb', position: [0, 0, 0] }],
    '/assets',
  );
  detail.register(batch);
  detail.update(new THREE.Vector3(), 1000);
  await tick();
  assert.equal(batch.children.length, 2);
  assert.equal(far.visible, false);
  detail.update(new THREE.Vector3(5000, 0, 0), 2000);
  assert.equal(batch.children.length, 1);
  assert.equal(far.visible, true);
  assert.deepEqual(released, ['/assets/near.glb']);
});

test('a near model still loading when the camera leaves is aborted, and freed if it arrives anyway', async () => {
  const far = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
  far.name = 'a';
  const batch = new THREE.Group().add(far);
  const released: string[] = [];
  let signal: AbortSignal | undefined;
  let arrive!: (group: THREE.Group) => void;
  const detail = streamedPoiDetail(
    {
      loadModule: (_url, _mod, s) => {
        signal = s;
        return new Promise<THREE.Group>((resolve) => {
          arrive = resolve;
        });
      },
      releaseModule: (url) => released.push(url),
    },
    [{ id: 'a', assetPath: 'far.glb', nearPath: 'near.glb', position: [0, 0, 0] }],
    '/assets',
  );
  detail.register(batch);
  detail.update(new THREE.Vector3(), 1000);
  assert.deepEqual(detail.urls(), ['/assets/near.glb']);
  detail.update(new THREE.Vector3(5000, 0, 0), 2000);
  assert.equal(signal?.aborted, true);
  arrive(new THREE.Group());
  await tick();
  assert.equal(batch.children.length, 1);
  assert.equal(far.visible, true);
  assert.deepEqual(released, ['/assets/near.glb']);
  assert.deepEqual(detail.urls(), []);
});
