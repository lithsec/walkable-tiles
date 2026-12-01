import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function planRollout(configured, rollout, only = '') {
  const requested = only.trim() ? only.split(',').map(s => s.trim()).filter(Boolean) : rollout.slices;
  const allowed = new Set(rollout.slices);
  const byName = new Map(configured.map(s => [s.name, s]));
  const names = [...new Set(requested)];
  if (!names.length) throw new Error('No rollout slices selected');
  const sources = new Map();
  const slices = names.map(name => {
    if (!allowed.has(name) || !byName.has(name)) throw new Error(`Unknown rollout slice: ${name}`);
    const s = byName.get(name);
    const key = `rollout-${createHash('sha256').update(s.url).digest('hex').slice(0, 16)}`;
    sources.set(s.url, { name: key, url: s.url });
    return { ...s, source_artifact: `source-${key}` };
  });
  // Two sequential bake batches, each safely below the GitHub matrix ceiling.
  if (slices.length > 512 || sources.size > 256) throw new Error('Rollout exceeds the two-batch matrix capacity');
  const half = Math.ceil(slices.length / 2);
  return { sources: [...sources.values()], first: slices.slice(0, half), second: slices.slice(half) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = process.argv[2];
  const plan = planRollout(JSON.parse(readFileSync('slices.json')), JSON.parse(readFileSync(manifest)), process.env.INPUT_SLICE || '');
  for (const [key, include] of Object.entries(plan)) {
    console.log(`${key}=${JSON.stringify({ include })}`);
    console.log(`${key}_count=${include.length}`);
  }
}
