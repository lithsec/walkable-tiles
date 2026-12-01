import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../..');
const url = 'https://download.geofabrik.de/test-latest.osm.pbf';
const poly = 'test\n1\n-71.08 42.34\n-71.04 42.34\n-71.04 42.38\n-71.08 42.38\n-71.08 42.34\nEND\nEND\n';

function fixture(t, mode = 'ok') {
  const dir = mkdtempSync(join(tmpdir(), 'tile-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(dir, 'input.osm'), '<osm version="0.6"><node id="1" lat="42.36" lon="-71.06"/><node id="2" lat="42.361" lon="-71.061"/><way id="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/><tag k="name" v="Test Street"/></way></osm>');
  const converted = spawnSync('osmium', ['cat', join(dir, 'input.osm'), '-o', join(dir, 'fixture.osm.pbf')], { encoding: 'utf8' });
  assert.equal(converted.status, 0, converted.stderr);
  writeFileSync(join(dir, 'fixture.poly'), poly);
  // Simulate transport failures and bad HTTP-200 bodies, but use real osmium
  // validation and the real downloader/manifest/bake code throughout.
  writeFileSync(join(bin, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FIXTURE_DIR;
const args = process.argv.slice(2);
const target = args[args.indexOf('-o') + 1];
const url = args[args.indexOf('-o') - 1];
const poly = url.endsWith('.poly');
const countFile = path.join(dir, poly ? 'poly-count' : 'pbf-count');
const count = fs.existsSync(countFile) ? +fs.readFileSync(countFile) + 1 : 1;
fs.writeFileSync(countFile, String(count));
const mode = process.env.FAKE_MODE;
if (mode === 'offline' || (mode === 'recover' && !poly && count <= 2)) process.exit(7);
if (mode === 'disk-full') process.exit(23);
if (mode === 'html' || (mode === 'bad-poly' && poly)) {
  fs.writeFileSync(target, '<html>Please wait</html>');
} else if (mode === 'truncated' && !poly) {
  const data = fs.readFileSync(path.join(dir, 'fixture.osm.pbf'));
  fs.writeFileSync(target, data.subarray(0, data.length - 10));
} else {
  fs.copyFileSync(path.join(dir, poly ? 'fixture.poly' : 'fixture.osm.pbf'), target);
}
`, { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_DIR: dir, FAKE_MODE: mode };
  const source = join(dir, 'source');
  const run = (verify = false, sourceUrl = url) => spawnSync('bash', [join(root, 'scripts/download-source.sh'), sourceUrl, source, ...(verify ? ['--verify'] : [])], { env, encoding: 'utf8' });
  return { dir, source, env, run, count: (kind) => Number(readFileSync(join(dir, `${kind}-count`), 'utf8')) };
}

test('connection failures recover within the bounded download attempts', t => {
  const f = fixture(t, 'recover');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.count('pbf'), 3);
  assert.equal(f.count('poly'), 1);
  assert.equal(f.run(true).status, 0);
});

for (const mode of ['offline', 'html', 'truncated', 'bad-poly', 'disk-full']) {
  test(`${mode} cannot produce a usable source artifact`, t => {
    const f = fixture(t, mode);
    assert.notEqual(f.run().status, 0);
    assert.equal(existsSync(join(f.source, 'source.json')), false);
    assert.equal(existsSync(join(f.source, 'in.osm.pbf.part')), false);
    assert.equal(existsSync(join(f.source, 'slice.poly.part')), false);
    assert.equal(f.count(mode === 'bad-poly' ? 'poly' : 'pbf'), mode === 'disk-full' ? 1 : 3);
  });
}

test('artifact verification rejects changed bytes and a different source URL', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  assert.notEqual(f.run(true, url.replace('test-', 'other-')).status, 0);
  writeFileSync(join(f.source, 'in.osm.pbf'), 'corrupted');
  assert.notEqual(f.run(true).status, 0);
});

test('a failed refresh invalidates the previous manifest', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  f.env.FAKE_MODE = 'offline';
  assert.notEqual(f.run().status, 0);
  assert.notEqual(f.run(true).status, 0);
});

test('bake uses the artifact without downloading and verifies packed tiles', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const out = join(f.dir, 'out');
  const result = spawnSync('bash', [join(root, 'scripts/bake-slice.sh'), url, 'test'], {
    cwd: f.dir,
    env: { ...f.env, FAKE_MODE: 'offline', SOURCE_DIR: f.source, OUT_DIR: out, R2_DRY_RUN: '1', DEM_DISABLE: '1' },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(f.count('pbf'), 1, 'bake must not request Geofabrik');
  assert.equal(f.count('poly'), 1);
  // The fixture has a road, so v4/v5 contain tiles; v5c can be empty without landcover.
  for (const version of ['v4', 'v5']) {
    assert.equal(existsSync(join(out, 'archive', version, 'test.idx.json')), true, result.stdout);
  }
  assert.match(result.stdout, /verified.*tiles byte-identical/);
});

test('bake refuses a tampered artifact before any tiling or publication', t => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  writeFileSync(join(f.source, 'slice.poly'), '<html>END</html>');
  const out = join(f.dir, 'out');
  const result = spawnSync('bash', [join(root, 'scripts/bake-slice.sh'), url, 'test'], {
    cwd: f.dir, env: { ...f.env, SOURCE_DIR: f.source, OUT_DIR: out, R2_DRY_RUN: '1' }, encoding: 'utf8', timeout: 10000,
  });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(out), false);
});
