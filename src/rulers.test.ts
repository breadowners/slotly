import test from 'node:test';
import assert from 'node:assert/strict';
import { graduations } from './rulers';

test('slider scales: true positions, readable spacing, full marks on round numbers', () => {
 for (const [min, max] of [[20, 2000], [6, 500], [5, 40], [0, 45], [0, 100], [20, 416], [0.4, 3], [35.5, 212.3]]) {
  const g = graduations(min, max, 250), step = g[1].at - g[0].at;
  assert.ok(g.length >= 8 && g.length <= 52, `${min}..${max}: ${g.length} marks`);
  assert.ok(step / (max - min) * 250 >= 5 - 1e-6, 'Marks never closer than 5 px');
  assert.ok(g.every(t => t.at >= min - 1e-9 && t.at <= max + 1e-9), 'Inside the range');
  const full = g.filter(t => t.tier === 2).map(t => t.at); if (full.length > 1) { const f = full[1] - full[0], lead = f / 10 ** Math.floor(Math.log10(f) + 1e-9); assert.ok([1, 2, 5].some(k => Math.abs(lead - k) < 1e-6), `${f}`); }
 }
 assert.deepEqual(graduations(5, 5, 250), []); assert.deepEqual(graduations(0, NaN, 250), []);
 assert.deepEqual(graduations(0, 100, 100).filter(t => t.tier === 2).map(t => t.at), [0, 50, 100]);
});
