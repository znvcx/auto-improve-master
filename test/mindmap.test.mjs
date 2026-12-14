import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMap } from '../lib/mindmap.mjs';

const step = (id, extra) => ({ id, projectId: 'p', kind: 'catalog', label: 'Catalogue (1/1)', status: 'done', ...extra });
const header = '\n=== Demo : tâche 2/9 ===\n[tests] Couvrir le calcul  (zone sensible : relis le commit)\n';

test('les passes d’une même tâche sont regroupées, la plus récente d’abord', () => {
  const map = buildMap([
    { startedAt: '2026-01-01', queue: [step('a', { status: 'failed', outcome: 'échec' })], logsByStep: { a: `${header}Correctif refusé conservé : x.patch\n` } },
    { startedAt: '2026-01-02', queue: [step('a', { outcome: 'commit', detail: 'abc1234 test: x' })], logsByStep: { a: header } },
  ], 'p');
  assert.equal(map.stages.length, 1);
  assert.equal(map.stages[0].title, 'Couvrir le calcul');
  assert.deepEqual(map.stages[0].attempts.map((a) => a.tone), ['ok', 'bad']);
  assert.equal(map.stages[0].attempts[0].commit, 'abc1234');
  assert.deepEqual(map.stages[0].attempts[1].points, ['Correctif refusé conservé : x.patch']);
  assert.deepEqual(map.totals, { passes: 2, ok: 1, bad: 1, none: 0, now: 0 });
});

test('les autres projets et les étapes jamais lancées sont écartés', () => {
  const map = buildMap([{
    startedAt: '2026-01-01',
    queue: [step('a', { projectId: 'q' }), step('b', { status: 'pending' }), step('c', { kind: 'issues', outcome: 'rien à faire' }), step('d', { status: 'skipped', outcome: 'annulé' })],
  }], 'p');
  assert.deepEqual(map.stages.map((s) => [s.key, s.attempts[0].tone]), [['issues', 'none']]);
});
