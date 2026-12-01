// Verify new coverage by actual archive contents, including islands on both sides
// of the date line. Run after publication; missing coverage must stay a failure.
// TILES_HOST=https://tiles.walktiles.xyz node scripts/verify-rollout.mjs [region]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { coverHas, decodeDirectory, findTile, tileId } from './archive.mjs';

const host = (process.env.TILES_HOST || '').replace(/\/$/, '');
if (!host) throw new Error('Set TILES_HOST to the published tile origin');
const rollout = JSON.parse(readFileSync(new URL('../rollouts/americas-oceania.json', import.meta.url)));
const configured = JSON.parse(readFileSync(new URL('../slices.json', import.meta.url)));
const probes = rollout.probes.filter(p => !process.argv[2] || p.region === process.argv[2]);
if (!probes.length) throw new Error('No probes selected');
const response = await fetch(`${host}/v5/archive/index.json`, { signal: AbortSignal.timeout(30000) });
if (!response.ok) throw new Error(`index: HTTP ${response.status}`);
const index = await response.json();
const directories = new Map();
async function range(path, offset, length) {
  const r = await fetch(`${host}/${path}`, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal: AbortSignal.timeout(30000) });
  if (r.status !== 206) { await r.body?.cancel(); throw new Error(`archive range: HTTP ${r.status}, expected 206`); }
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.length !== length) throw new Error('Archive range length mismatch');
  return bytes;
}
let failed = 0;
for (const p of probes) {
  try {
    const owners = configured.filter(s => (s.name === p.region || s.name.startsWith(`${p.region}-`)) && (!s.clip || (() => {
      const [w, south, e, n] = s.clip.split(',').map(Number);
      return p.lng >= w && p.lng < e && p.lat >= south && p.lat < n;
    })()));
    if (owners.length !== 1) throw new Error(`Expected one configured owner, got ${owners.length}`);
    const name = owners[0].name;
    const i = Math.floor(p.lat / 0.01), j = Math.floor(p.lng / 0.01);
    const entries = index.slices.filter(e => (e.slice === name || new RegExp(`^${name}-[a-z]{1,2}$`).test(e.slice)) && coverHas(e.cover, i, j, e.coverBlock));
    let tile;
    for (const entry of entries) {
      if (!directories.has(entry.path)) directories.set(entry.path, decodeDirectory(gunzipSync(await range(entry.path, ...entry.dir))));
      const dir = directories.get(entry.path), k = findTile(dir, tileId(i, j));
      if (k < 0) continue;
      tile = JSON.parse(gunzipSync(await range(entry.path, entry.tileData[0] + dir.offsets[k], dir.lengths[k])));
      break;
    }
    if (!tile) throw new Error(`No published terrain tile from ${name}`);
    if (tile.v !== 5 || !tile.ways?.length) throw new Error('Missing v5 road geometry');
    if (!tile.ways.some(w => w.points.some(pt => Math.floor(pt.lat / 0.01) === i && Math.floor(pt.lng / 0.01) === j))) {
      throw new Error('No road geometry inside the requested cell');
    }
    console.log(`ok ${p.label}: ${name}, ${tile.ways.length} ways`);
  } catch (e) { failed++; console.error(`FAIL ${p.label}: ${e.message}`); }
}
console.log(`${probes.length - failed}/${probes.length} probes passed`);
process.exitCode = failed ? 1 : 0;
