// Partition a Geofabrik region into bounded, non-overlapping ownership clips.
// Read the complete PBF in each bake: clipping the PBF can break multipolygons.
export function dayFor(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 28 + 1;
}

function cut(ring, axis, boundary, greater) {
  const out = [];
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length];
    const insideA = greater ? a[axis] >= boundary : a[axis] <= boundary;
    const insideB = greater ? b[axis] >= boundary : b[axis] <= boundary;
    if (insideA) out.push(a);
    if (insideA !== insideB) {
      const t = (boundary - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

function area(ring) {
  return Math.abs(ring.reduce((sum, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0)) / 2;
}

export function regionSlices(feature, whole = false) {
  const { id, urls } = feature.properties;
  if (!id || !urls?.pbf) throw new Error('Region must have an id and PBF URL');
  if (whole) return [{ name: id, url: urls.pbf, day: dayFor(id) }];
  const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates]
    : feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : null;
  if (!polygons) throw new Error(`Unsupported geometry for ${id}`);
  const boxes = new Map();
  // Test exterior rings conservatively. A hole may produce an empty slice, but must
  // never cause us to drop an island. Final ownership still uses the complete .poly.
  for (const [ring] of polygons) {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    if (Math.max(...xs) - Math.min(...xs) > 180) throw new Error(`${id}: unsplit date-line ring`);
    for (let x = Math.floor(Math.min(...xs) / 5) * 5; x < Math.max(...xs); x += 5) {
      for (let y = Math.floor(Math.min(...ys) / 5) * 5; y < Math.max(...ys); y += 5) {
        let clipped = ring;
        for (const [axis, bound, greater] of [[0, x, true], [0, x + 5, false], [1, y, true], [1, y + 5, false]]) {
          clipped = cut(clipped, axis, bound, greater);
        }
        if (area(clipped) > 1e-9) boxes.set(`${x},${y}`, [x, y, x + 5, y + 5]);
      }
    }
  }
  return [...boxes.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(box => {
    const [x, y] = box;
    const name = `${id}-${x < 0 ? 'w' : 'e'}${Math.abs(x)}-${y < 0 ? 's' : 'n'}${Math.abs(y)}`;
    return { name, url: urls.pbf, day: dayFor(name), clip: box.join(',') };
  });
}
