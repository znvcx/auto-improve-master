import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  analyzeStepFailure,
  buildFailureAnalysisPrompt,
  buildFailureIssuePayload,
  createFailureIssue,
  parseFailureAnalysisResponse,
  shouldAnalyzeFailure,
} from '../lib/failure-analysis.mjs';
import { nextSteps } from '../lib/queue.mjs';
import { buildStepSummary } from '../lib/step-summary.mjs';

test('shouldAnalyzeFailure : filtre uniquement les vrais échecs', () => {
  assert.equal(shouldAnalyzeFailure({ status: 'failed', outcome: 'échec' }), true);
  assert.equal(shouldAnalyzeFailure({ status: 'failed', outcome: 'échec', dryRun: true }), false);
  assert.equal(shouldAnalyzeFailure({ status: 'failed', outcome: 'interrompu' }), false);
  assert.equal(shouldAnalyzeFailure({ status: 'failed', outcome: 'annulé' }), false);
  assert.equal(shouldAnalyzeFailure({ status: 'failed', outcome: 'quota épuisé' }), false);
  assert.equal(shouldAnalyzeFailure({ status: 'done', outcome: 'commit' }), false);
  assert.equal(shouldAnalyzeFailure({ status: 'skipped', outcome: 'étape passée' }), false);
});

test('parseFailureAnalysisResponse : accepte JSON brut ou bloc markdown', () => {
  const raw = '```json\n' + JSON.stringify({
    classification: 'structural',
    avoidable: true,
    cause: 'Délai trop court sur les tests',
    recommendation: 'Augmenter checkTimeoutMs',
    suggestedIssueTitle: 'Augmenter le délai des tests',
    suggestedIssueBody: 'Les tests dépassent 10 min.',
  }) + '\n```';

  const parsed = parseFailureAnalysisResponse(raw);
  assert.equal(parsed.classification, 'structural');
  assert.equal(parsed.avoidable, true);
  assert.equal(parsed.cause, 'Délai trop court sur les tests');
  assert.equal(parsed.recommendation, 'Augmenter checkTimeoutMs');
  assert.equal(parsed.suggestedIssueTitle, 'Augmenter le délai des tests');
  assert.ok(parsed.analyzedAt);

  const normal = parseFailureAnalysisResponse(JSON.stringify({
    classification: 'normal',
    avoidable: false,
    cause: 'Bug métier ambigu',
    recommendation: 'Demander une précision dans l’issue',
    suggestedIssueTitle: 'Ne devrait pas être gardé',
    suggestedIssueBody: 'Ne devrait pas être gardé',
  }));
  assert.equal(normal.classification, 'normal');
  assert.equal(normal.avoidable, false);
  assert.equal(normal.suggestedIssueTitle, '');
  assert.equal(normal.suggestedIssueBody, '');
});

test('analyzeStepFailure : retourne le diagnostic ou une erreur propre sans lever', async () => {
  const step = { id: 's1', kind: 'catalog', label: 'Catalogue', provider: 'claude', model: 'sonnet', status: 'failed', outcome: 'échec', detail: 'tests en échec' };
  const ok = await analyzeStepFailure({
    step,
    logText: 'Erreur : timeout dépassé',
    projectPath: '/tmp/proj',
    aiRunner: async () => JSON.stringify({
      classification: 'structural',
      avoidable: true,
      cause: 'Timeout insuffisant',
      recommendation: 'Augmenter le délai',
      suggestedIssueTitle: 'Timeout',
      suggestedIssueBody: 'Détails',
    }),
  });
  assert.equal(ok.classification, 'structural');
  assert.equal(ok.provider, 'claude');
  assert.equal(ok.model, 'sonnet');
  assert.equal(ok.error, undefined);

  const fail = await analyzeStepFailure({
    step,
    logText: '',
    projectPath: '/tmp/proj',
    aiRunner: async () => { throw new Error('CLI indisponible'); },
  });
  assert.equal(fail.classification, 'unknown');
  assert.match(fail.error, /CLI indisponible/);
});

test('buildFailureAnalysisPrompt et createFailureIssue', async () => {
  const step = { id: 's2', kind: 'catalog', label: 'Catalogue', provider: 'codex', model: 'gpt-6.2-sol:medium', status: 'failed', outcome: 'échec', detail: 'Plafond dépassé' };
  const prompt = buildFailureAnalysisPrompt({ step, logText: 'trop de lignes modifiées' });
  assert.match(prompt, /Plafond dépassé/);
  assert.match(prompt, /structural/);

  const analysis = {
    classification: 'structural',
    avoidable: true,
    cause: 'Plafond trop bas',
    recommendation: 'Ajuster maxChangedLines',
    suggestedIssueTitle: 'Revoir maxChangedLines',
    suggestedIssueBody: 'Le plafond bloque les passes légitimes.',
  };
  const payload = buildFailureIssuePayload(step, analysis);
  assert.equal(payload.title, 'Revoir maxChangedLines');
  assert.match(payload.body, /Plafond trop bas/);

  let calledArgs = null;
  const created = await createFailureIssue({
    projectPath: '/tmp/proj',
    step,
    analysis,
    label: 'source:auto-improve',
    runner: async (_cmd, args) => {
      calledArgs = args;
      return { status: 0, stdout: 'https://github.com/org/repo/issues/99\n', stderr: '' };
    },
  });
  assert.equal(created.number, 99);
  assert.equal(created.url, 'https://github.com/org/repo/issues/99');
  assert.deepEqual(calledArgs.slice(0, 3), ['issue', 'create', '--title']);
});

test('après une étape en échec, l’analyse a lieu et l’étape suivante du projet démarre', async () => {
  const serveur = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const extrait = (debut, fin) => serveur.slice(serveur.indexOf(debut), serveur.indexOf(fin));
  const etape = (id) => ({ id, kind: 'cure', projectId: 'p', projectPath: '/p', label: id, provider: 'agy', status: 'pending' });
  const queue = [etape('vague-1'), etape('vague-2')];
  const analyses = [];
  await runInNewContext(
    `${extrait('function emitStepEnd(', 'function runnerSupports(')}${extrait('async function runSingleStep(', 'async function executeDeployBatch(')}\nexecuteQueue(null)`,
    {
      state: { queue, logsByStep: {}, activeChildren: new Map() },
      buildStepSummary, nextSteps, shouldAnalyzeFailure, cureTokensLeft: () => Infinity,
      appConfig: { get: () => undefined }, exhaustedEngines: new Map(), runnerUpdateFailed: new Set(), pilotOffer: null,
      getProjects: () => [{ id: 'p', path: '/p', name: 'P' }],
      beginRun() {}, finishRun: async () => {}, persistRun() {}, broadcast() {}, appendLog() {},
      setActiveChild() {}, pilotStep: async () => true, pilotRedo: async () => {}, allowedStep: () => true, runnerSupports: () => true,
      ensureWorkBranch: async () => ({ ok: true }), workBranch: () => 'main',
      spawnStreaming: async () => (queue[0].status === 'running' ? 1 : 0),
      parseStepOutcome: (_log, code) => ({ outcome: code ? 'échec' : 'commit', detail: '' }),
      analyzeStepFailure: async ({ step }) => { analyses.push(step.id); return { classification: 'normal' }; },
    },
  );
  assert.deepEqual(queue.map((s) => s.status), ['failed', 'done']);
  assert.deepEqual(analyses, ['vague-1']);
  assert.equal(queue[0].summary.achieved, 'no');
});
