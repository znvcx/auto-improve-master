import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildMap } from '../lib/mindmap.mjs';
import { listRuns, recoverRuns, saveRun } from '../lib/history.mjs';
import { buildStepSummary, stepObjective } from '../lib/step-summary.mjs';

test('buildStepSummary : étape réussie (commit) avec ligne Objectif explicite', () => {
  const log = '=== Demo : issue #42 ===\n[issue] Résumer chaque étape\nObjectif : Afficher objectif, statut et raison\n=== Résultat : commit ===\nabc1234 feat: résumé\n';
  const summary = buildStepSummary(
    { kind: 'issue', issueNumber: 42, status: 'done', outcome: 'commit', detail: 'abc1234 feat: résumé' },
    log,
  );
  assert.equal(summary.objective, 'Afficher objectif, statut et raison');
  assert.equal(summary.achieved, 'yes');
  assert.equal(summary.achievedLabel, 'Oui');
  assert.equal(summary.reason, '');
});

test('buildStepSummary : étape en échec extrait la vraie raison', () => {
  const log = '=== Demo : tâche 1/3 ===\n[tests] Renforcer les tests\n=== Résultat : échec ===\nDeuxième échec d\'affilée : le catalogue passe à la tâche suivante.\nnpm test en échec : retour arrière.\nJournal : x.log\n';
  const summary = buildStepSummary(
    { kind: 'catalog', label: 'Catalogue (1/1)', status: 'failed', outcome: 'échec', detail: "Deuxième échec d'affilée : le catalogue passe à la tâche suivante." },
    log,
  );
  assert.equal(summary.objective, 'Renforcer les tests');
  assert.equal(summary.achieved, 'no');
  assert.equal(summary.achievedLabel, 'Non');
  assert.equal(summary.reason, 'npm test en échec : retour arrière.');
});

test('buildStepSummary : partiel, sans changement, ignoré, en cours, en attente et simulation', () => {
  const partial = buildStepSummary({ kind: 'issues', status: 'done', outcome: 'partiel', detail: 'Un seul fichier modifié' });
  assert.equal(partial.achieved, 'partial');
  assert.equal(partial.achievedLabel, 'Partiellement');
  assert.equal(partial.reason, 'Un seul fichier modifié');

  const none = buildStepSummary({ kind: 'issues', status: 'done', outcome: 'rien à faire', detail: 'Aucune issue ouverte à traiter' });
  assert.equal(none.achieved, 'none');
  assert.equal(none.achievedLabel, 'Sans changement');
  assert.equal(none.reason, 'Aucune issue ouverte à traiter');

  const skipped = buildStepSummary({ kind: 'deploy', status: 'skipped', outcome: 'annulé', detail: 'Arrêt demandé' });
  assert.equal(skipped.achieved, 'skipped');
  assert.equal(skipped.achievedLabel, 'Ignoré');
  assert.equal(skipped.reason, 'Arrêt demandé');

  const running = buildStepSummary({ kind: 'prs', status: 'running' });
  assert.equal(running.achieved, 'running');
  assert.equal(running.achievedLabel, 'En cours');
  assert.equal(running.reason, '');

  const pending = buildStepSummary({ kind: 'wrapup', status: 'pending' });
  assert.equal(pending.achieved, 'pending');
  assert.equal(pending.achievedLabel, 'En attente');

  const sim = buildStepSummary({ kind: 'catalog', status: 'done', outcome: 'simulation', detail: 'Simulation terminée' });
  assert.equal(sim.achieved, 'yes');
  assert.equal(sim.achievedLabel, 'Oui (simulation)');
});

test('stepObjective : fallbacks par type d’étape et taskFocus', () => {
  assert.equal(stepObjective({ kind: 'issue', issueNumber: 12 }), 'Résoudre l’issue GitHub #12');
  assert.equal(stepObjective({ kind: 'prs', prFix: 7 }), 'Corriger la Pull Request #7');
  assert.equal(stepObjective({ kind: 'prs' }), 'Analyser les Pull Requests ouvertes sur GitHub');
  assert.equal(stepObjective({ kind: 'deploy' }), 'Déployer le projet en production');
  assert.equal(stepObjective({ kind: 'catalog' }, '', { taskFocus: 'Vérifier les permissions API' }), 'Vérifier les permissions API');
});

test('buildMap attache summary à chaque passe', () => {
  const header = '\n=== Demo : tâche 2/9 ===\n[tests] Couvrir le calcul\n';
  const map = buildMap([
    { startedAt: '2026-01-01', queue: [{ id: 'a', projectId: 'p', kind: 'catalog', label: 'Catalogue (1/1)', status: 'failed', outcome: 'échec', detail: 'Erreur syntaxe' }], logsByStep: { a: header } },
  ], 'p');
  const attempt = map.stages[0].attempts[0];
  assert.equal(attempt.summary.achieved, 'no');
  assert.equal(attempt.summary.achievedLabel, 'Non');
  assert.equal(attempt.summary.reason, 'Erreur syntaxe');
});

test('history : listRuns expose achievedCount/notAchievedCount et recoverRuns met à jour summary', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aim-summary-hist-'));
  try {
    await saveRun(dir, {
      id: 'run-open',
      complete: false,
      startedAt: '2026-12-25T00:00:00Z',
      finishedAt: '2026-12-25T00:01:00Z',
      queue: [
        { id: 's1', projectId: 'p', projectName: 'Demo', kind: 'catalog', status: 'done', outcome: 'commit', detail: 'ok' },
        { id: 's2', projectId: 'p', projectName: 'Demo', kind: 'issues', status: 'running' },
        { id: 's3', projectId: 'p', projectName: 'Demo', kind: 'prs', status: 'pending' },
      ],
      logsByStep: {},
    });
    const recovered = await recoverRuns(dir);
    assert.equal(recovered, 1);

    const runs = await listRuns(dir);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].achievedCount, 1);
    assert.equal(runs[0].notAchievedCount, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
