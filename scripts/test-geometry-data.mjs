import assert from 'node:assert/strict';
import { validateMesh, writeSTL, writeOBJ } from '../src/exporters/geometry-data.js';

const source = { vertices: [[0, 0, 0], [2, 0, 0], [0, 3, 0]], faces: [[0, 1, 2]] };
const mesh = validateMesh(source);
assert.deepEqual(mesh.normals, [[0, 0, 1]]);
assert.deepEqual(mesh.bounds, { min: [0, 0, 0], max: [2, 3, 0] });
const ascii = await writeSTL(mesh, 'triangle.stl').text();
assert.match(ascii, /facet normal 0 0 1/);
const binary = new DataView(await writeSTL(mesh, 'triangle.stl', { binary: true }).arrayBuffer());
assert.equal(binary.byteLength, 134); assert.equal(binary.getUint32(80, true), 1);
assert.equal(binary.getFloat32(92, true), 1);
for (const attrs of [
  {}, { uvs: [0, 0, 1, 0, 0, 1] },
  { vertexNormals: [[0, 0, 1], [0, 0, 1], [0, 0, 1]] },
  { uvs: [[0, 0], [1, 0], [0, 1]], vertexNormals: [[0, 0, 1], [0, 0, 1], [0, 0, 1]] }
]) {
  const text = await writeOBJ(mesh, { ...source, ...attrs }).text();
  const face = text.split('\n').find(line => line.startsWith('f '));
  assert.equal(face, attrs.vertexNormals ? attrs.uvs ? 'f 1/1/1 2/2/2 3/3/3' : 'f 1//1 2//2 3//3' : attrs.uvs ? 'f 1/1 2/2 3/3' : 'f 1 2 3');
}
for (const invalid of [
  { vertices: [], faces: [] },
  { ...source, faces: [[0, 1, 99]] }, { ...source, faces: [[0, 1, 1.5]] },
  { ...source, faces: [[0, 1]] }, { ...source, faces: [[0, 0, 0]] },
  { ...source, vertices: [[NaN, 0, 0], [1, 0, 0], [0, 1, 0]] }
]) assert.throws(() => validateMesh(invalid), /\[p5.export\]/);
assert.equal(validateMesh({ ...source, faces: [[0, 0, 0], [0, 1, 2]] }).skippedFaces, 1);
assert.throws(() => writeOBJ(mesh, { ...source, uvs: [0, 0] }), /UVs/);
assert.throws(() => writeOBJ(mesh, { ...source, vertexNormals: [[0, 0, 1]] }), /normals/);
assert.deepEqual(source.vertices, [[0, 0, 0], [2, 0, 0], [0, 3, 0]], 'Serializing must not mutate source geometry');
console.log('PASS mesh validation, STL normals/bytes, OBJ attribute references, degenerate faces, immutable source');
