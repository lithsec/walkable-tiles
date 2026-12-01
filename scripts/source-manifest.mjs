// Bind a source artifact to its URL and bytes. No old-source fallback: artifacts
// belong to one workflow run, and a broken/missing polygon must not widen ownership.
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const files = ['in.osm.pbf', 'slice.poly'];
async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function validatePoly(text) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 7 || /[<>]/.test(lines[0])) throw new Error('Invalid polygon header');
  let i = 1, rings = 0;
  while (i < lines.length && lines[i] !== 'END') {
    if (!/^\S+$/.test(lines[i++])) throw new Error('Invalid polygon ring');
    const points = [];
    while (i < lines.length && lines[i] !== 'END') {
      const parts = lines[i++].split(/\s+/);
      const [lon, lat] = parts.map(Number);
      if (parts.length !== 2 || !Number.isFinite(lon) || !Number.isFinite(lat)
          || Math.abs(lon) > 180 || Math.abs(lat) > 90) throw new Error('Invalid polygon coordinate');
      points.push([lon, lat]);
    }
    if (points.length < 4 || String(points[0]) !== String(points.at(-1)) || lines[i++] !== 'END') {
      throw new Error('Incomplete polygon ring');
    }
    rings++;
  }
  if (!rings || lines[i++] !== 'END' || i !== lines.length) throw new Error('Incomplete polygon file');
}

const [mode, dir, url] = process.argv.slice(2);
if (mode === 'poly') {
  validatePoly(await readFile(dir, 'utf8'));
} else if (mode === 'create' || mode === 'verify') {
  validatePoly(await readFile(join(dir, 'slice.poly'), 'utf8'));
  const sha256 = Object.fromEntries(await Promise.all(files.map(async file => [file, await digest(join(dir, file))])));
  const path = join(dir, 'source.json');
  if (mode === 'create') {
    await writeFile(path, JSON.stringify({ version: 1, url, downloadedAt: new Date().toISOString(), sha256 }) + '\n');
  } else {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    if (manifest.version !== 1 || manifest.url !== url || files.some(file => manifest.sha256?.[file] !== sha256[file])) {
      throw new Error('Source artifact URL or checksum mismatch');
    }
    console.log(`[source] verified artifact downloaded at ${manifest.downloadedAt}`);
  }
} else if (mode !== undefined) {
  throw new Error(`Unknown source manifest mode: ${mode}`);
}
