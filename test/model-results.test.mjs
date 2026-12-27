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
  const reussite = { ...modele, status: 'done', outcome: 'commit' };
  const echec = { ...modele, status: 'failed', outcome: 'échec' };
  const sonnetAgy = { ...reussite, provider: 'agy' };
  const sauver = (id, steps, complete = true) => saveRun(dir, {
    id, complete, logsByStep: {}, queue: steps.map((step, index) => ({ id: `etape-${index}`, ...step })),
  });

  assert.deepEqual(await listModelResults(dir), []);
  // Ancien cycle sans indicateur de lancement.
  await sauver('run-01', [reussite]);
  await sauver('run-02', [
    { ...reussite, runnerStarted: true, outcome: 'rien à faire' },
    { ...echec, runnerStarted: true }, sonnetAgy,
    { ...reussite, model: 'sonnet:high' },
    { ...reussite, dryRun: true },
    { ...reussite, status: 'skipped' },
    { ...reussite, outcome: 'en attente' },
    { ...reussite, detail: 'Aucune issue ouverte à traiter' },
    { ...echec, runnerStarted: false },
    { ...echec, outcome: 'quota épuisé' },
    { ...echec, detail: 'Coupée par le quota. Limite atteinte' },
    { ...echec, forceStopped: true },
    { status: 'done', outcome: 'déployé' },
  ]);
  await sauver('run-03', [{ ...echec, status: 'running' }], false);

  assert.deepEqual(await listModelResults(dir, 1), [
    { ...modele, successes: 1, failures: 1, total: 2, score: 50, errorRate: 50 },
    { provider: 'agy', model: 'sonnet', successes: 1, failures: 0, total: 1, score: 100, errorRate: 0 },
    { provider: 'claude', model: 'sonnet:high', successes: 1, failures: 0, total: 1, score: 100, errorRate: 0 },
  ]);
  await recoverRuns(dir);
  await writeFile(path.join(dir, 'run-04.json'), '{');
  assert.deepEqual((await listModelResults(dir))[0], {
    ...modele, successes: 2, failures: 1, total: 3, score: 67, errorRate: 33,
  });
});
