import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as issues from '../lib/issues.mjs';
import { getRun, saveRun } from '../lib/history.mjs';
import { buildStepSummary } from '../lib/step-summary.mjs';

const url = 'https://github.exemple.fr/equipe/projet/issues/42';
const repli = 'https://github.com/autre/depot/issues/42';
const projet = { id: 'projet', path: '/projet', githubUrl: 'https://github.com/autre/depot', openIssues: [] };
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const serveur = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');

function extrait(source, debut, fin) {
  const start = source.indexOf(debut);
  const end = source.indexOf(fin, start + debut.length);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

function suivi(project = projet) {
  const stepsList = { classList: { toggle() {} } };
  const selectedStepIssue = {};
  const ecouteurs = new Map();
  const contexte = {
    URL, projectsData: [project], stepsList, selectedStepIssue, logZone: {},
    progressEl: {}, pipelineProgress: {}, selectedStepLabel: {}, btnAllLogs: {}, logOutput: {},
    queue: [], logsByStep: {}, selectedStepId: null, isRunning: false, autoScroll: false,
    stepState: () => ['ok', 'État'], isLockErrorStep: () => false,
    renderLogStreams() {}, getCurrentLogText: () => '', formatLogHtml: (texte) => texte,
    updateBanner() {}, scheduleRenderLog() { runInNewContext('renderLog()', contexte); },
    refreshStatus() {}, refreshClaudeUsage() {}, refreshAgyUsage() {}, refreshCodexUsage() {},
    historyModal: { close() {} }, historyModalError: {}, setRunningUi() {}, renderTokenUsage() {},
    withButtonLoading: async (_btn, _label, fn) => fn(),
    eventSource: null,
    EventSource: class { addEventListener(nom, fn) { ecouteurs.set(nom, fn); } },
  };
  runInNewContext([
    extrait(app, 'function esc(', 'function fmtElapsed('),
    extrait(app, 'function stepIssueNumber(', 'stepsList.addEventListener('),
    extrait(app, 'function renderLog() {', 'function scheduleRenderLog('),
    extrait(app, 'function connectEvents() {', "  es.addEventListener('run_end'") + '}',
    'connectEvents()',
  ].join('\n'), contexte);
  return {
    contexte,
    evenement(nom, data) { ecouteurs.get(nom)?.({ data: JSON.stringify(data) }); },
    afficher() { runInNewContext('renderSteps(); renderLog();', contexte); },
    liens() {
      return [stepsList.innerHTML, selectedStepIssue.innerHTML ?? '']
        .map((html) => html.match(/href="([^"]+)" target="_blank"/)?.[1]);
    },
  };
}

for (const [kind, ghOk, outcome] of [
  ['issue', true, 'en attente'],
  ['issues', true, 'rien à faire'],
  ['issues', false, 'commit'],
]) {
  test(`suivi ${kind}, gh ${ghOk ? 'disponible' : 'en échec'}, en direct et après Revoir`, async () => {
    const ui = suivi();
    const step = {
      id: 'etape', kind, projectId: projet.id, projectName: 'Projet', projectPath: projet.path,
      label: kind === 'issue' ? 'Issue #42' : 'Issues',
      ...(kind === 'issue' ? { issueNumber: 42 } : {}),
    };
    const logsByStep = {};
    const state = { queue: [step], logsByStep, activeChildren: new Map() };
    ui.contexte.queue = [structuredClone(step)];
    ui.contexte.selectedStepId = step.id;
    const runner = Promise.withResolvers();
    const annonce = Promise.withResolvers();
    const consultations = [];
    const execution = runInNewContext(
      extrait(serveur, 'function emitStepEnd(', 'function runnerSupports(')
      + extrait(serveur, 'async function runSingleStep(', 'async function executeQueue(')
      + '\nrunSingleStep(step, [projet], new Set())', {
        step, projet, state, buildStepSummary, exhaustedEngines: new Map(), pilotStep: async () => true, persistRun() {}, allowedStep: () => true, runnerSupports: () => false,
        ensureWorkBranch: async () => ({ ok: true }), workBranch: () => 'main',
        USAGE_MARKER: 'USAGE', QUOTA_MARKER: 'QUOTA', MOTIF_MARKER: 'MOTIF',
        async spawnStreaming(_cmd, _args, _path, { onData }) {
          onData('=== Projet : issue #42 ===\n');
          annonce.resolve();
          return runner.promise;
        },
        broadcast: (nom, data) => ui.evenement(nom, data),
        appendLog(stepId, text) {
          logsByStep[stepId] += text;
          ui.evenement('log', { stepId, text });
        },
        fetchIssueUrl: (path, number) => issues.fetchIssueUrl(path, number, async (...args) => {
          consultations.push(args);
          return ghOk ? { status: 0, stdout: JSON.stringify({ number: 42, url }) } : { status: 1 };
        }),
        parseStepOutcome: () => ({ outcome }), pilotRedo: async () => {},
      },
    );
    const attendu = Array(2).fill(ghOk ? url : repli);
    try {
      await Promise.race([execution, annonce.promise]);
      await new Promise(setImmediate);
      assert.equal(step.status, 'running');
      assert.deepEqual(ui.liens(), attendu);
      assert.deepEqual(consultations, [
        ['gh', ['issue', 'view', '42', '--json', 'number,url'], projet.path, { timeoutMs: 5000 }],
      ]);
    } finally {
      runner.resolve(0);
      await execution;
    }
    assert.equal(step.status, 'done');
    assert.equal(step.outcome, outcome);
    const dir = await mkdtemp(join(tmpdir(), 'aim-liens-'));
    try {
      const id = 'run-2026-12-17T10-00-00';
      await saveRun(dir, { id, queue: state.queue, logsByStep });
      ui.contexte.fetch = async () => ({ ok: true, json: async () => ({ run: await getRun(dir, id) }) });
      await runInNewContext(`loadRun('${id}', null)`, ui.contexte);
      ui.contexte.selectedStepId = step.id;
      ui.afficher();
      assert.deepEqual(ui.liens(), attendu);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test('ancien cycle : numéro du journal, URL connue et repli du projet', () => {
  const connue = 'https://github.exemple.fr/equipe/projet/issues/7';
  const ui = suivi({ ...projet, openIssues: [{ number: 7, url: connue }] });
  ui.contexte.queue = [{ id: 'ancienne', kind: 'issues', projectId: projet.id, status: 'done' }];
  ui.contexte.selectedStepId = 'ancienne';
  for (const [numero, lien] of [[7, connue], [42, repli]]) {
    ui.contexte.logsByStep.ancienne = `=== Projet : issue #${numero} ===\n`;
    ui.afficher();
    assert.deepEqual(ui.liens(), [lien, lien]);
  }
  ui.contexte.projectsData = [];
  ui.afficher();
  assert.deepEqual(ui.liens(), [undefined, undefined]);
  ui.contexte.logsByStep.ancienne = '';
  ui.afficher();
  assert.equal(ui.contexte.selectedStepIssue.hidden, true);
});
