import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionSlices } from '../region-slices.mjs';
import { planRollout } from '../plan-rollout.mjs';

const rectangle = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const feature = polygons => ({ properties: { id: 'islands', urls: { pbf: 'https://example.test/islands-latest.osm.pbf' } }, geometry: { type: 'MultiPolygon', coordinates: polygons.map(r => [r]) } });
const owns = (s, x, y) => {
  const [w, south, e, n] = s.clip.split(',').map(Number);
  return x >= w && x < e && y >= south && y < n;
};

test('date-line islands stay separate and every point has one owner', () => {
  const slices = regionSlices(feature([rectangle(178, -45, 179.9, -40), rectangle(-179.9, -45, -176, -40)]));
  assert.equal(slices.length, 2);
  for (const x of [178.5, 179.8, -179.8, -176.5]) assert.equal(slices.filter(s => owns(s, x, -42)).length, 1);
  assert.equal(slices.filter(s => owns(s, 0, -42)).length, 0);
});

test('adjacent clips partition their shared edges without overlap', () => {
  const slices = regionSlices(feature([rectangle(-7, -7, 7, 7)]));
  for (let x = -6; x <= 6; x++) for (let y = -6; y <= 6; y++) {
    assert.equal(slices.filter(s => owns(s, x, y)).length, 1, `${x},${y}`);
  }
});

test('polygon intersection excludes bounding-box corners without dropping islands', () => {
  const slices = regionSlices(feature([[[0, 0], [10, 0], [0, 10], [0, 0]], rectangle(16, 16, 17, 17)]));
  assert.equal(slices.filter(s => owns(s, 9, 9)).length, 0);
  assert.equal(slices.filter(s => owns(s, 16.5, 16.5)).length, 1);
});

test('unsplit date-line rings are rejected instead of spanning the planet', () => {
  assert.throws(() => regionSlices(feature([rectangle(-179, -45, 179, -40)])), /date-line/);
});

const configured = JSON.parse(readFileSync(new URL('../../slices.json', import.meta.url)));
const rollout = JSON.parse(readFileSync(new URL('../../rollouts/americas-oceania.json', import.meta.url)));

test('rollout downloads each source once and includes every requested slice once', () => {
  const plan = planRollout(configured, rollout);
  const all = [...plan.first, ...plan.second];
  assert.equal(plan.sources.length, 32);
  assert.equal(all.length, 335);
  assert.deepEqual(all.map(s => s.name), rollout.slices);
  assert.ok(plan.first.length <= 256 && plan.second.length <= 256);
  for (const s of all) {
    assert.ok(plan.sources.some(src => src.url === s.url && s.source_artifact === `source-${src.name}`));
  }
});

test('selective reruns deduplicate names and reject typos or out-of-scope slices', () => {
  const name = rollout.slices[0];
  const plan = planRollout(configured, rollout, `${name}, ${name}`);
  assert.equal(plan.first.length, 1);
  assert.equal(plan.second.length, 0);
  assert.throws(() => planRollout(configured, rollout, 'typo'), /Unknown rollout slice/);
  assert.throws(() => planRollout(configured, rollout, 'massachusetts'), /Unknown rollout slice/);
});

test('configured ownership names, schedule and new clipping bounds are safe', () => {
  const names = new Set(configured.map(s => s.name));
  assert.equal(names.size, configured.length);
  for (const s of configured) {
    assert.ok(Number.isInteger(s.day) && s.day >= 1 && s.day <= 28);
    assert.equal(new URL(s.url).hostname, 'download.geofabrik.de');
    for (const other of names) assert.ok(!new RegExp(`^${s.name}-[a-z]{1,2}$`).test(other), `${other} collides with ${s.name}'s archive shards`);
  }
  const newSlices = configured.filter(s => rollout.slices.includes(s.name));
  for (const s of newSlices.filter(s => s.clip)) {
    const [w, south, e, n] = s.clip.split(',').map(Number);
    assert.equal(e - w, 5);
    assert.equal(n - south, 5);
    assert.ok(w >= -180 && e <= 180 && south >= -90 && n <= 90);
    for (const other of newSlices.filter(t => t.url === s.url && t.name !== s.name && t.clip)) {
      const [ow, os, oe, on] = other.clip.split(',').map(Number);
      assert.ok(e <= ow || oe <= w || n <= os || on <= south, `${s.name} overlaps ${other.name}`);
    }
  }
  const days = Array.from({ length: 28 }, (_, k) => configured.filter(s => s.day === k + 1).length);
  assert.ok(Math.max(...days) < 256, 'daily bake fits a single GitHub matrix');
});

test('every rollout city and remote-island probe has exactly one planned owner', () => {
  for (const p of rollout.probes) {
    const matches = configured.filter(s => (s.name === p.region || s.name.startsWith(`${p.region}-`)) && (!s.clip || owns(s, p.lng, p.lat)));
    assert.equal(matches.length, 1, p.label);
    assert.ok(rollout.slices.includes(matches[0].name), p.label);
  }
});
