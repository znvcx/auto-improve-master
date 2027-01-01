import { codexExecArgs, FALLBACK_CODEX_MODELS, parseCodexModels, parseCodexRateLimits } from '../lib/codex.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { bumpVersion, deploymentStatus, deployGithubWorkflow, deployYnh, fetchWithRetry, hasYnhManifestFields, updateYnhManifest } from '../lib/deploy.mjs';
import { ensureMainBranch, getGitStatus, getHeadSha } from '../lib/git.mjs';
import { githubRepoUrl, parseGithubStatusResults } from '../lib/github.mjs';
import { getRun, listRuns, recoverRuns, saveRun, truncateLog } from '../lib/history.mjs';
import { validateRequestSecurity } from '../lib/http-security.mjs';
import { getProjectStatus, invalidateProjectStatusCache, loadProjects, removeRunLock, taskYield } from '../lib/projects.mjs';
import { expiringQuotas, nextExpiring, stoppedByQuota, suggestSwitch } from '../lib/pilot.mjs';
import { buildQueue, parseStepOutcome, redoStep, switchEngine } from '../lib/queue.mjs';
import { cancelPcShutdown, schedulePcShutdown } from '../lib/shutdown.mjs';
import { computeWindowStats, FIVE_HOURS_MS, getClaudeModels, parseClaudeModelsResponse, SEVEN_DAYS_MS } from '../lib/claude-usage.mjs';
import { spawnStreaming } from '../lib/exec.mjs';
import { CLAUDE_MODELS, FALLBACK_AGY_MODELS, parseAgyModelsOutput, parseAgyUsageJson } from '../lib/agy-usage.mjs';
import {
  createStreamJsonPrinter,
  extractAgyTokenEntries,
  extractClaudeTokenEntries,
  extractCodexTokenEntries,
  mergeTokenUsage,
  parseUsageMarkerLine,
  USAGE_MARKER,
} from '../lib/token-usage.mjs';

const SAMPLE_PROJECTS = [
  { id: 'tribumanager', name: 'TribuManager', path: '/tmp/tm' },
  { id: 'solocial', name: 'Solocial', path: '/tmp/solocial' },
];

function cleanAimEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('AIM_')) delete env[key];
  }
  return { ...env, ...extra };
}


/* ---------- Quota épuisé, relecteur Codex, confiance du dossier ---------- */

import { parseQuotaMarkerLine, QUOTA_MARKER } from '../lib/queue.mjs';
import { claudeTrustStatus } from '../lib/setup.mjs';

/** Dépôt jetable avec le vrai run.mjs, une tâche, et un faux moteur (script préchargé) décrit par `fakeSource`. */
function runnerRepo(t, fakeSource, { sensitive = false, checks = [], checkTimeoutMs, baseline } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-moteur-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runnerDir = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(runnerDir, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'templates', 'run.mjs'), path.join(runnerDir, 'run.mjs'));
  fs.writeFileSync(path.join(runnerDir, 'tasks.json'), JSON.stringify([{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x', sensitive }, { id: 't2', area: 'bugs', title: 'Suite', focus: 'y' }]));
  fs.writeFileSync(path.join(runnerDir, 'config.json'), JSON.stringify({ name: 'Essai', protected: [], allowedBash: [], checks, checkTimeoutMs, baseline }));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  fs.writeFileSync(path.join(dir, 'exemple.txt'), 'base\n');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Essai', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base');
  const fake = path.join(dir, '.auto-improve', 'moteurs.cjs');
  fs.mkdirSync(path.dirname(fake));
  fs.writeFileSync(fake, fakeSource);
  const run = (...extra) => spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs', ...extra], { cwd: dir, encoding: 'utf8', timeout: 20_000, env: cleanAimEnv() });
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, '.auto-improve', 'state.json'), 'utf8'));
  return { dir, git, run, state };
}

/** Source d'un faux « claude » (auteur) et d'un faux « codex » (relecteur) : deux scripts Node lancés à la place. */
function fakeEngines({ author, codex }) {
  return `const cp = require('node:child_process');
const { spawn, spawnSync } = cp;
cp.spawnSync = (cmd, args, opts) => (cmd === 'claude' || /^codex(?:\\.exe)?$/.test(require('node:path').basename(cmd)) ? { status: 0 } : spawnSync(cmd, args, opts));
cp.spawn = (cmd, args, opts) => {
  if (cmd === 'claude') return spawn(process.execPath, ['-e', ${JSON.stringify(author)}], opts);
  if (/^codex(?:\\.exe)?$/.test(require('node:path').basename(cmd))) return spawn(process.execPath, ['-e', ${JSON.stringify(codex || 'process.exit(0)')}, ...args], opts);
  return spawn(cmd, args, opts);
};
require('node:module').syncBuiltinESMExports();`;
}

test('quota épuisé : la tâche n’est pas un échec, elle reste la prochaine et le serveur est prévenu', (t) => {
  const { git, run, state, dir } = runnerRepo(t, fakeEngines({
    author: "process.stderr.write(\"You've hit your 5-hour limit · resets 10pm (Europe/Zurich)\\n\"); process.exit(1);",
  }));
  const res = run();
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /=== Résultat : quota épuisé ===/);
  const marker = res.stdout.split('\n').find((l) => l.includes(QUOTA_MARKER));
  assert.deepEqual(parseQuotaMarkerLine(marker)?.provider, 'claude');
  assert.match(parseQuotaMarkerLine(marker).message, /5-hour limit/);
  const s = state();
  assert.equal(s.next, 0, 'la tâche n’avance pas');
  assert.equal(s.history[0].quota, true);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(!fs.existsSync(path.join(dir, '.auto-improve', 'patches')), 'aucun correctif conservé pour un quota');
  // Même après trois coupures par le quota, la tâche n’est pas abandonnée.
  run();
  run();
  assert.equal(state().next, 0);
});

test('un message de limite dans le texte de l’IA ne passe pas pour un quota épuisé', (t) => {
  const { run, state } = runnerRepo(t, fakeEngines({
    author: "console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Ajout d un rate limit sur la route'}]}})); process.exit(1);",
  }));
  const res = run();
  assert.doesNotMatch(res.stdout, /quota épuisé/);
  assert.equal(state().history[0].quota, undefined);
});

const CODEX_LINE = (text) => `console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: ${JSON.stringify(text)} } }));`;
const WRITE_AUTHOR = "require('node:fs').writeFileSync('exemple.txt', 'amélioré\\n'); console.log('fait');";

test('contre-expertise Codex : le dernier verdict compte, le commit est créé', (t) => {
  const { git, run } = runnerRepo(t, fakeEngines({
    author: WRITE_AUTHOR,
    // Un relecteur bavard annonce d'abord une piste, puis rend son verdict final.
    codex: `${CODEX_LINE('Je vérifie. VERDICT: REJET possible si le test manque.')}${CODEX_LINE('VERDICT: OK\nRien à signaler.')}`,
  }));
  const res = run('--review', 'codex');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Contre-expertise par Codex/);
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');
  assert.match(git('log', '-1', '--format=%B'), /Co-Authored-By: Claude/);
});

test('contre-expertise Codex : un rejet est renvoyé une fois à l’auteur', (t) => {
  const { git, run } = runnerRepo(t, fakeEngines({
    author: "const fs=require('node:fs'); const p=fs.readFileSync(0,'utf8'); fs.writeFileSync('exemple.txt', p.includes('Corrige la cause') ? 'corrigé\\n' : 'brouillon\\n');",
    codex: "const fs=require('node:fs'); const ok = fs.readFileSync('exemple.txt','utf8').includes('corrigé'); console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text: ok ? 'VERDICT: OK' : 'VERDICT: REJET\\nCorrige la cause.'}}));",
  }));
  const res = run('--review', 'codex');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Nouvelle tentative/);
  assert.equal(fs.readFileSync(path.join(git('rev-parse', '--show-toplevel').trim(), 'exemple.txt'), 'utf8').trim(), 'corrigé');
});

test('contre-expertise : relecteur muet deux fois, commit validé par les vérifications ; refusé en zone sensible', (t) => {
  const muet = { author: WRITE_AUTHOR, codex: 'process.exit(1);' };
  const normal = runnerRepo(t, fakeEngines(muet));
  const res = normal.run('--review', 'codex');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal((res.stdout.match(/nouvel essai/g) || []).length, 1);
  assert.match(normal.git('log', '-1', '--format=%B'), /Contre-expertise indisponible/);

  const sensible = runnerRepo(t, fakeEngines(muet), { sensitive: true });
  const res2 = sensible.run('--review', 'codex');
  assert.equal(res2.status, 1, res2.stdout + res2.stderr);
  assert.match(res2.stdout, /Contre-expertise sans verdict/);
  assert.equal(sensible.git('rev-list', '--count', 'HEAD').trim(), '1');
});

test('quota du relecteur : la tâche est arrêtée comme un quota épuisé, au nom du relecteur', (t) => {
  const { run, git } = runnerRepo(t, fakeEngines({
    author: WRITE_AUTHOR,
    codex: "console.log(JSON.stringify({type:'turn.failed',error:{message:\"You've hit your usage limit. Try again later.\"}})); process.exit(1);",
  }));
  const res = run('--review', 'codex');
  assert.match(res.stdout, /=== Résultat : quota épuisé ===/);
  assert.equal(parseQuotaMarkerLine(res.stdout.split('\n').find((l) => l.includes(QUOTA_MARKER)))?.provider, 'codex');
  assert.equal(git('status', '--porcelain'), '');
});

test('vérification bloquée : arrêtée au délai, correctif conservé sans seconde tentative', (t) => {
  const hang = `"${process.execPath}" -e "setInterval(() => {}, 1000)"`;
  const { run, git, dir } = runnerRepo(t, fakeEngines({ author: WRITE_AUTHOR }), { checks: [{ label: 'Tests', command: hang }], checkTimeoutMs: 1500, baseline: false });
  const started = Date.now();
  const res = run();
  assert.ok(Date.now() - started < 15_000, 'le runner rend la main');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /Tests : délai dépassé/);
  assert.doesNotMatch(res.stdout, /Nouvelle tentative/);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1');
  assert.equal(fs.readdirSync(path.join(dir, '.auto-improve', 'patches')).filter((f) => f.endsWith('.json')).length, 1);
});

test('vérification : l’entrée standard est fermée, une commande qui la lit ne bloque pas', (t) => {
  const readsStdin = `"${process.execPath}" -e "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"`;
  const { run, git } = runnerRepo(t, fakeEngines({ author: WRITE_AUTHOR }), { checks: [{ label: 'Tests', command: readsStdin, timeoutMs: 5000 }] });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');
});

test('parseQuotaMarkerLine : moteur inconnu ou JSON abîmé ignorés', () => {
  assert.equal(parseQuotaMarkerLine('rien'), null);
  assert.equal(parseQuotaMarkerLine(`${QUOTA_MARKER}{pas du json`), null);
  assert.equal(parseQuotaMarkerLine(`${QUOTA_MARKER}${JSON.stringify({ provider: 'inconnu', message: 'x' })}`), null);
  assert.deepEqual(parseQuotaMarkerLine(`${QUOTA_MARKER}${JSON.stringify({ provider: 'codex', message: 'limite' })}`), { provider: 'codex', message: 'limite' });
});

test('claudeTrustStatus : dossier approuvé, non approuvé, ou fichier illisible', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(claudeTrustStatus('C:\\Projets\\Site', home), null, 'pas de ~/.claude.json');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: {
    [path.resolve('C:\\Projets\\Site').replaceAll('\\', '/').toLowerCase()]: { hasTrustDialogAccepted: true },
    [path.resolve('C:\\Projets\\Autre').replaceAll('\\', '/')]: { hasTrustDialogAccepted: false },
  } }));
  assert.equal(claudeTrustStatus('C:\\Projets\\Site', home), true, 'casse et séparateurs sans effet');
  assert.equal(claudeTrustStatus('C:\\Projets\\Autre', home), false);
  assert.equal(claudeTrustStatus('C:\\Projets\\Jamais', home), false);
});

test('githubRepoUrl : SSH, HTTPS, suppression des identifiants et repli sur githubRepo', () => {
  assert.equal(githubRepoUrl('git@github.com:znvcx/auto-improve-master.git'), 'https://github.com/znvcx/auto-improve-master');
  assert.equal(githubRepoUrl('ssh://git@github.com/znvcx/repo.git/'), 'https://github.com/znvcx/repo');
  assert.equal(githubRepoUrl('https://user:secret@github.com/znvcx/repo.git'), 'https://github.com/znvcx/repo');
  assert.equal(githubRepoUrl('', 'znvcx/repo'), 'https://github.com/znvcx/repo');
  assert.equal(githubRepoUrl('not-a-url', 'pas valide'), null);
});

test('buildQueue et redoStep renseignent issueNumber pour les issues ciblées ou reprises', () => {
  const [targeted] = buildQueue({ projects: ['solocial'], specificIssue: 18 }, SAMPLE_PROJECTS);
  assert.equal(targeted.issueNumber, 18);
  const [generic] = buildQueue({ projects: ['solocial'], runIssues: true }, SAMPLE_PROJECTS);
  assert.equal(generic.issueNumber, undefined);
  const redo = redoStep(generic, 'codex', '=== Solocial : issue #42 ===\n');
  assert.equal(redo.issueNumber, 42);
  assert.equal(redoStep(targeted, 'codex', '').issueNumber, 18);
});

test('public/style.css : .dock reste dans le flux normal sans position sticky sur mobile', () => {
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const dockMatch = css.match(/\.dock\s*\{([^}]*)\}/);
  assert.ok(dockMatch, 'la règle .dock doit exister');
  assert.doesNotMatch(dockMatch[1], /\bposition\s*:\s*sticky\b/);
  assert.doesNotMatch(dockMatch[1], /\bbottom\s*:\s*0\b/);
  assert.doesNotMatch(dockMatch[1], /\bz-index\s*:\s*2\b/);

  const desktopMatch = css.match(/@media\s*\(min-width:\s*1100px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(desktopMatch, 'la media query @media (min-width: 1100px) doit exister');
  assert.doesNotMatch(desktopMatch[1], /\.dock\s*\{\s*position\s*:\s*static\s*;?\s*\}/);
});

test('runClaude : à l’expiration du délai, tue l’arborescence et retourne un échec sans quota', (t) => {
  const hang = `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const path = require('node:path');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(process.cwd(), '.auto-improve', 'sub.pid'), String(child.pid));
    process.stderr.write('429 rate limit exceeded\\n');
    setInterval(() => {}, 1000);
  `;
  const timeoutHook = `
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms >= 45 * 60 * 1000 ? 300 : ms, ...args);
  `;
  const { run, dir } = runnerRepo(t, `${timeoutHook}\n${fakeEngines({ author: hang })}`);
  const res = run('--no-pipeline');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /Délai dépassé : arrêt/);
  assert.doesNotMatch(res.stdout, /QUOTA_HIT|quota épuisé/i);
  const subPid = Number(fs.readFileSync(path.join(dir, '.auto-improve', 'sub.pid'), 'utf8'));
  let alive = true;
  try {
    process.kill(subPid, 0);
  } catch {
    alive = false;
  }
  if (alive) {
    try { process.kill(subPid, 'SIGKILL'); } catch { /* déjà mort */ }
  }
  assert.equal(alive, false, 'le sous-processus enfant doit avoir été tué');
});

test('runClaude : journalise une erreur stdin et renvoie 1 si le moteur sort avec 0 sans lire une invite volumineuse', (t) => {
  const { run, dir, git } = runnerRepo(t, fakeEngines({ author: 'process.exit(0);' }));
  const tasksPath = path.join(dir, 'scripts', 'auto-improve', 'tasks.json');
  const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
  tasks[0].focus = 'x'.repeat(4 * 1024 * 1024);
  fs.writeFileSync(tasksPath, JSON.stringify(tasks));
  git('add', 'scripts/auto-improve/tasks.json');
  git('-c', 'user.name=Essai', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'grosse invite');
  const res = run('--no-pipeline');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /Erreur d’écriture sur stdin/);
});

test('parseClaudeModelsResponse et getClaudeModels récupèrent les modèles via API avec cache et repli', async () => {
  const parsed = parseClaudeModelsResponse({
    data: [
      { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
      { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
      { id: 'claude-opus-5-6', display_name: 'Doublon ignoré' },
      { id: '', display_name: 'Sans ID' },
      { id: 'claude-opus-5-5' },
    ],
  });
  assert.deepEqual(parsed, [
    { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
    { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
    { id: 'claude-opus-5-5', label: 'claude-opus-5-5' },
  ]);

  let calls = 0;
  const fakeFetch = async (url, opts) => {
    calls += 1;
    assert.equal(url, 'https://api.anthropic.com/v1/models?limit=100');
    assert.equal(opts.headers['x-api-key'], 'sk-test-key');
    return {
      ok: true,
      json: async () => ({
        data: [
          { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
        ],
      }),
    };
  };

  const first = await getClaudeModels({ force: true, apiKey: 'sk-test-key', fetchImpl: fakeFetch });
  assert.equal(first.length, 2);
  assert.equal(calls, 1);

  const cached = await getClaudeModels({ force: false, apiKey: 'sk-test-key', fetchImpl: fakeFetch });
  assert.equal(cached.length, 2);
  assert.equal(calls, 1);

  const afterFail = await getClaudeModels({
    force: true,
    apiKey: 'sk-test-key',
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  assert.equal(afterFail.length, 2);

  let leaked = false;
  const spyFetch = async () => {
    leaked = true;
    return { ok: true, json: async () => ({ data: [] }) };
  };
  await getClaudeModels({
    force: true,
    url: 'http://attaquant.exemple/v1/models',
    apiKey: 'sk-secret-key',
    fetchImpl: spyFetch,
  });
  assert.equal(leaked, false, 'getClaudeModels ne doit pas contacter un hôte tiers avec les identifiants');
});

test('computeWindowStats, parseAgyUsageJson et extractClaudeTokenEntries ignorent les valeurs invalides', () => {
  const now = Date.parse('2026-12-09T20:00:00.000Z');
  assert.equal(
    computeWindowStats({ utilization_precise: NaN, utilization: 42 }, FIVE_HOURS_MS, now).usedPercent,
    42,
  );
  assert.equal(
    computeWindowStats({ utilization_precise: Infinity, utilization: NaN }, FIVE_HOURS_MS, now).usedPercent,
    null,
  );

  const agyBad = parseAgyUsageJson(JSON.stringify({
    command: {
      data: {
        groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: null }] }],
      },
    },
  }), now);
  assert.equal(agyBad.fiveHour, null);

  const fallback = extractClaudeTokenEntries(
    { modelUsage: { broken: null }, usage: { input_tokens: 12, output_tokens: 8 } },
    'sonnet',
  );
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].model, 'sonnet');
  assert.equal(fallback[0].totalTokens, 20);
});

test('buildQueue équilibre le nombre de passes sur les projets moins avancés', () => {
  const list = [
    { id: 'a', name: 'A', path: '/a' },
    { id: 'b', name: 'B', path: '/b' },
    { id: 'c', name: 'C', path: '/c' },
  ];
  const passCounts = { a: 10, b: 7, c: 8 };

  // Sans l’option : ordre round-robin habituel, 2 passes par projet.
  const regular = buildQueue({ projects: ['a', 'b', 'c'], catalogIterations: 2, passCounts }, list);
  assert.deepEqual(regular.map((s) => s.projectId), ['a', 'b', 'c', 'a', 'b', 'c']);

  // Avec l’option : les 6 passes vont d’abord rattraper B (7→10) et C (8→10), puis A (10→11).
  const balanced = buildQueue({
    projects: ['a', 'b', 'c'], catalogIterations: 2, balancePasses: true, passCounts,
  }, list);
  assert.deepEqual(balanced.map((s) => s.projectId), ['b', 'b', 'c', 'b', 'c', 'a']);
  const countById = (id) => balanced.filter((s) => s.projectId === id).length;
  assert.deepEqual({ a: countById('a'), b: countById('b'), c: countById('c') }, { a: 1, b: 3, c: 2 });

  // Budget plus petit : seul les projets les moins avancés reçoivent une passe.
  const catchUp = buildQueue({
    projects: ['a', 'b', 'c'], catalogIterations: 1, balancePasses: true, passCounts: { a: 10, b: 7, c: 7 },
  }, list);
  assert.deepEqual(catchUp.map((s) => s.projectId), ['b', 'c', 'b']);

  // File épuisée pour un projet moins avancé : les passes restantes vont aux autres projets sans étape vide.
  const unequal = buildQueue({
    projects: ['a', 'b'],
    catalogIterations: 1,
    balancePasses: true,
    passCounts: { a: 0, b: 10 },
    perProject: { a: { runIssues: false }, b: { runIssues: true, maxIssues: 2 } },
  }, list.slice(0, 2));
  assert.deepEqual(unequal.map((s) => s.projectId), ['a', 'a', 'b', 'b']);
  assert.ok(unequal.every((s) => typeof s.kind === 'string' && typeof s.label === 'string'));

  // Sans passCounts, même avec balancePasses, retombe sur le round-robin classique.
  const withoutCounts = buildQueue({
    projects: ['a', 'b'],
    catalogIterations: 2,
    balancePasses: true,
  }, list.slice(0, 2));
  assert.deepEqual(withoutCounts.map((s) => s.projectId), ['a', 'b', 'a', 'b']);
});

test('saveState écrit state.json atomiquement sans le tronquer en cas de coupure', (t) => {
  const crashOnStateWrite = `
    const fs = require('node:fs');
    const origWrite = fs.writeFileSync;
    fs.writeFileSync = (file, data, opts) => {
      const target = String(file);
      if (target.endsWith('state.json') || target.endsWith('state.json.tmp')) {
        origWrite(file, String(data).slice(0, 10), opts);
        process.exit(1);
      }
      return origWrite(file, data, opts);
    };
    require('node:module').syncBuiltinESMExports();
  `;
  const { dir, run, state } = runnerRepo(t, crashOnStateWrite);
  const initialState = {
    next: 1,
    history: [{ id: 't1', outcome: 'commit', date: '2026-01-01T00:00:00.000Z' }],
    stats: { totalPasses: 1, commits: 1 },
    motifsVus: ['m1'],
    triedIssues: [42],
  };
  fs.writeFileSync(path.join(dir, '.auto-improve', 'state.json'), `${JSON.stringify(initialState, null, 2)}\n`);

  const res = run('--reset');
  assert.notEqual(res.status, 0);
  assert.deepEqual(state(), initialState, 'state.json doit rester intact après une coupure pendant la sauvegarde');
});
