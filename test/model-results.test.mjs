import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listModelResults, recoverRuns, saveRun } from '../lib/history.mjs';

test('résultats des modèles : historique, fenêtre, fournisseurs et étapes exclues', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aim-model-results-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modele = { provider: 'claude', model: 'sonnet' };
  const reussite = { ...modele, review: 'codex', status: 'done', outcome: 'commit' };
  const echec = { ...reussite, status: 'failed', outcome: 'échec' };
  const sonnetAgy = { ...reussite, provider: 'agy' };
  const revue = 'Contre-expertise par Codex (gpt) …\n';
  const accord = revue + 'VERDICT: OK\n';
  const verdictFinal = (verdict, outcome = 'échec') => 'Contre-expertise finale : ' + verdict + '\n=== Résultat : ' + outcome + ' ===\n';
  const sauver = (id, steps, complete = true) => saveRun(dir, {
    id, complete,
    logsByStep: Object.fromEntries(steps.map(({ log }, index) => ['etape-' + index, log || ''])),
    queue: steps.map(({ log, ...step }, index) => ({ id: 'etape-' + index, ...step })),
  });

  assert.deepEqual(await listModelResults(dir), []);
  // Ancien cycle sans indicateur de lancement.
  await sauver('run-01', [{ ...reussite, log: accord }]);
  await sauver('run-02', [
    { ...reussite, runnerStarted: true, outcome: 'rien à faire' },
    { ...reussite, log: revue + 'VERDICT: REJET\nNouvelle tentative (1/2) …\n' + accord + verdictFinal('acceptée', 'commit') },
    { ...echec, detail: 'Refusé par la contre-expertise : retour arrière.' },
    { ...sonnetAgy, log: accord },
    { ...echec, model: 'sonnet:high', log: verdictFinal('refusée') },
    { ...reussite, review: null, log: accord },
    { ...reussite, log: 'VERDICT: OK\n' },
    { ...reussite, log: accord + '[avertissement] Contre-expertise indisponible' },
    { ...reussite, log: accord + 'Nouvelle tentative (1/2) …\n' },
    { ...reussite, log: accord + verdictFinal('sans verdict', 'commit') },
    { ...reussite, dryRun: true },
    { ...reussite, status: 'skipped' },
    { ...reussite, outcome: 'en attente' },
    { ...reussite, detail: 'Aucune issue ouverte à traiter' },
    { ...echec, runnerStarted: false },
    { ...echec, outcome: 'quota épuisé' },
    { ...echec, detail: 'Coupée par le quota. Limite atteinte' },
    { ...echec, forceStopped: true, log: verdictFinal('refusée') },
    { status: 'done', outcome: 'déployé' },
  ]);
  await sauver('run-03', [{ ...echec, status: 'running' }], false);

  assert.deepEqual(await listModelResults(dir, 1), [
    { ...modele, successes: 1, failures: 1, total: 2, score: 50, errorRate: 50 },
    { provider: 'agy', model: 'sonnet', successes: 1, failures: 0, total: 1, score: 100, errorRate: 0 },
    { provider: 'claude', model: 'sonnet:high', successes: 0, failures: 1, total: 1, score: 0, errorRate: 100 },
  ]);
  await recoverRuns(dir);
  await writeFile(path.join(dir, 'run-04.json'), '{');
  assert.deepEqual((await listModelResults(dir))[0], {
    ...modele, successes: 2, failures: 1, total: 3, score: 67, errorRate: 33,
  });
});
