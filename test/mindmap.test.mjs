import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMap, failureReason } from '../lib/mindmap.mjs';
import { parseStepOutcome } from '../lib/queue.mjs';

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

test('buildMap rattache le résumé de la tâche prévue depuis tasks.json et les étapes intégrées', () => {
  const tasks = [{ id: 't1', title: 'Couvrir le calcul', focus: 'Ajouter des tests unitaires sur le moteur de calcul.', scope: 'fix', sensitive: true }];
  const map = buildMap([{
    startedAt: '2026-01-02',
    queue: [step('a', { outcome: 'commit' }), step('b', { kind: 'prs', outcome: 'rien à faire' })],
    logsByStep: { a: header },
  }], 'p', { tasks });
  const calc = map.stages.find((s) => s.title === 'Couvrir le calcul');
  const prs = map.stages.find((s) => s.key === 'prs');
  assert.equal(calc.focus, 'Ajouter des tests unitaires sur le moteur de calcul.');
  assert.equal(calc.scope, 'fix');
  assert.equal(calc.sensitive, true);
  assert.match(prs.focus, /Pull Requests/);
});

test('failureReason extrait la vraie raison en cas de deuxième échec, rejet ou contre-expertise sans verdict', () => {
  const stuckLog = `${header}\n=== Résultat : échec ===\nDeuxième échec d'affilée : le catalogue passe à la tâche suivante.\nFichiers protégés modifiés (tasks.json) : retour arrière.\nJournal : x.log\n`;
  assert.equal(
    failureReason({ status: 'failed', outcome: 'échec', detail: "Deuxième échec d'affilée : le catalogue passe à la tâche suivante." }, stuckLog),
    'Fichiers protégés modifiés (tasks.json) : retour arrière.',
  );

  const rejectLog = `${header}VERDICT: REJET\nLe test ne vérifie pas le cas limite.\nCorriger la condition de bord.\n\nCorrectif refusé conservé : x.patch\n`;
  assert.equal(
    failureReason({ status: 'failed', outcome: 'échec', detail: 'Refusé par la contre-expertise : retour arrière.' }, rejectLog),
    'Refusé par la contre-expertise : Le test ne vérifie pas le cas limite. Corriger la condition de bord.',
  );

  const noVerdictLog = `${header}Contre-expertise par Antigravity (model) …\njetski: permission denied\n\n=== Résultat : échec ===\nContre-expertise sans verdict : retour arrière.\n`;
  assert.equal(
    failureReason({ status: 'failed', outcome: 'échec', detail: 'Contre-expertise sans verdict : retour arrière.' }, noVerdictLog),
    'Contre-expertise sans verdict : retour arrière. — jetski: permission denied',
  );
});

test('parseStepOutcome ignore la ligne de rotation pour garder la vraie raison', () => {
  const out = parseStepOutcome('=== Résultat : échec ===\nDeuxième échec d\'affilée : le catalogue passe à la tâche suivante.\nnpm test en échec : retour arrière.\nJournal : x.log\n', 1, false);
  assert.deepEqual(out, { outcome: 'échec', detail: 'npm test en échec : retour arrière.' });
});
