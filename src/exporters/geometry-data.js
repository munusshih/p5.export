/** Validated mesh data and portable STL/OBJ writers. */
function fail(message) { throw new Error(`[p5.export] ${message}`); }

function vector(value, label) {
  const result = Array.isArray(value) ? value.slice(0, 3) : [value?.x, value?.y, value?.z];
  if (result.length !== 3 || !result.every(Number.isFinite)) fail(`${label} must contain three finite coordinates`);
  return result;
}

export function validateMesh(source) {
  if (!source || !Array.isArray(source.vertices) || !Array.isArray(source.faces)) fail('Expected a geometry with vertices and triangular faces');
  if (!source.vertices.length || !source.faces.length) fail('No triangles were captured. Draw a solid mesh or provide an export geometry');
  const vertices = source.vertices.map((point, index) => vector(point, `Vertex ${index}`));
  const normals = [];
  const faces = source.faces.map((face, index) => {
    if (!Array.isArray(face) || face.length !== 3) fail(`Face ${index} must have three vertex indices`);
    if (!face.every(value => Number.isInteger(value) && value >= 0 && value < vertices.length)) fail(`Face ${index} has an invalid vertex index`);
    const [a, b, c] = face.map(value => vertices[value]);
    const u = b.map((value, axis) => value - a[axis]);
    const v = c.map((value, axis) => value - a[axis]);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...cross);
    if (!Number.isFinite(length)) fail(`Face ${index} exceeds the supported coordinate range`);
    // p5 spheres/cones have collapsed triangles at their poles.
    if (length === 0) return null;
    normals.push(cross.map(value => value / length));
    return face.slice();
  }).filter(Boolean);
  if (!faces.length) fail('The geometry contains only zero-area triangles');
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const face of faces) for (const index of face) for (let axis = 0; axis < 3; axis++) {
    bounds.min[axis] = Math.min(bounds.min[axis], vertices[index][axis]);
    bounds.max[axis] = Math.max(bounds.max[axis], vertices[index][axis]);
  }
  return { vertices, faces, normals, bounds, skippedFaces: source.faces.length - faces.length };
}

export function geometryInfo(mesh) {
  return { vertices: mesh.vertices.length, triangles: mesh.faces.length, skippedFaces: mesh.skippedFaces, bounds: mesh.bounds };
}

export function writeSTL(mesh, name, { binary = false } = {}) {
  if (binary) {
    const data = new ArrayBuffer(84 + 50 * mesh.faces.length);
    new Uint8Array(data).set(new TextEncoder().encode('p5.export binary STL'));
    const view = new DataView(data);
    view.setUint32(80, mesh.faces.length, true);
    let offset = 84;
    mesh.faces.forEach((face, index) => {
      const coordinates = [...mesh.normals[index], ...face.flatMap(vertex => mesh.vertices[vertex])];
      for (const value of coordinates) {
        if (!Number.isFinite(Math.fround(value))) fail('A coordinate cannot be represented in binary STL');
        view.setFloat32(offset, value, true); offset += 4;
      }
      view.setUint16(offset, 0, true); offset += 2;
    });
    return new Blob([data], { type: 'model/stl' });
  }
  const label = name.replace(/[\r\n]/g, ' ').replace(/\.stl$/i, '');
  const lines = [`solid ${label}`];
  mesh.faces.forEach((face, index) => {
    lines.push(`facet normal ${mesh.normals[index].join(' ')}`, 'outer loop');
    for (const vertex of face) lines.push(`vertex ${mesh.vertices[vertex].join(' ')}`);
    lines.push('endloop', 'endfacet');
  });
  lines.push(`endsolid ${label}`);
  return new Blob([lines.join('\n') + '\n'], { type: 'model/stl' });
}

export function writeOBJ(mesh, source) {
  const lines = ['# p5.export mesh; coordinates use the sketch coordinate system'];
  for (const point of mesh.vertices) lines.push(`v ${point.join(' ')}`);
  let hasUVs = false;
  if (source.uvs?.length) {
    const uvs = Array.isArray(source.uvs[0]) ? source.uvs.flat() : Array.from(source.uvs);
    if (uvs.length !== mesh.vertices.length * 2 || !uvs.every(Number.isFinite)) fail('OBJ UVs must provide one finite pair per vertex');
    for (let index = 0; index < uvs.length; index += 2) lines.push(`vt ${uvs[index]} ${uvs[index + 1]}`);
    hasUVs = true;
  }
  let hasNormals = false;
  if (source.vertexNormals?.length) {
    if (source.vertexNormals.length !== mesh.vertices.length) fail('OBJ normals must provide one vector per vertex');
    source.vertexNormals.forEach((normal, index) => lines.push(`vn ${vector(normal, `Normal ${index}`).join(' ')}`));
    hasNormals = true;
  }
  for (const face of mesh.faces) lines.push('f ' + face.map(vertex => {
    const index = vertex + 1;
    return hasNormals ? `${index}/${hasUVs ? index : ''}/${index}` : hasUVs ? `${index}/${index}` : `${index}`;
  }).join(' '));
  return new Blob([lines.join('\n') + '\n'], { type: 'text/plain' });
}
