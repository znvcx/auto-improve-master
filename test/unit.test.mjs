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

test('buildQueue interleaves steps round-robin across projects, respects perProject overrides, and specificTask', () => {
  const queue = buildQueue(
    {
      projects: ['solocial', 'tribumanager'],
      catalogIterations: 1,
      runIssues: false,
      runPrs: false,
      perProject: {
        solocial: { catalogIterations: 2, runPrs: true },
      },
    },
    SAMPLE_PROJECTS,
  );

  assert.equal(queue.length, 4);
  assert.deepEqual(
    queue.map((s) => [s.id, s.projectId, s.kind]),
    [
      ['step-1', 'solocial', 'catalog'],
      ['step-2', 'tribumanager', 'catalog'],
      ['step-3', 'solocial', 'catalog'],
      ['step-4', 'solocial', 'prs'],
    ],
  );

  const taskQueue = buildQueue(
    { projects: ['tribumanager'], specificTask: 'auth-check', dryRun: true },
    SAMPLE_PROJECTS,
  );
  assert.equal(taskQueue.length, 1);
  assert.deepEqual(taskQueue[0].args, [
    'scripts/auto-improve/run.mjs',
    '--task',
    'auth-check',
    '--provider',
    'claude',
    '--model',
    'sonnet',
    '--dry',
  ]);

  const agyQueue = buildQueue(
    { projects: ['solocial'], catalogIterations: 1, provider: 'agy' },
    SAMPLE_PROJECTS,
  );
  assert.equal(agyQueue[0].provider, 'agy');
  assert.equal(agyQueue[0].model, 'gemini-4-hydrogen-medium');
  assert.deepEqual(agyQueue[0].args, [
    'scripts/auto-improve/run.mjs',
    '--provider',
    'agy',
    '--model',
    'gemini-4-hydrogen-medium',
  ]);
});

test('parseStepOutcome extracts structured outcomes and errors', () => {
  assert.deepEqual(parseStepOutcome('anything', 0, true), {
    outcome: 'simulation',
    detail: 'Simulation terminée',
  });
  assert.deepEqual(parseStepOutcome('log\n=== Résultat : commit ===\nfix(ui): bouton\n', 0, false), {
    outcome: 'commit',
    detail: 'fix(ui): bouton',
  });
  assert.deepEqual(parseStepOutcome('Aucune issue auto-improve à corriger.', 0, false), {
    outcome: 'rien à faire',
    detail: 'Aucune issue ouverte à traiter',
  });
  assert.deepEqual(parseStepOutcome('Erreur : git dirty', 1, false), {
    outcome: 'échec',
    detail: 'git dirty',
  });
});

test('updateYnhManifest only updates [resources.sources.main]', () => {
  const manifest = `id = "solocial"
version = "0.3.0~ynh1"

[resources.sources.main]
url = "https://example.com/old.tar.gz"
sha256 = "oldsha"

[resources.sources.assets]
url = "https://example.com/assets.tar.gz"
sha256 = "keepme"
`;
  const updated = updateYnhManifest(manifest, '0.3.1', 'https://github.com/znvcx/solocial/archive/refs/tags/v0.3.1.tar.gz', 'newsha');
  assert.match(updated, /version = "0\.3\.1~ynh1"/);
  assert.match(updated, /\[resources\.sources\.main\]\nurl = "https:\/\/github\.com\/znvcx\/solocial\/archive\/refs\/tags\/v0\.3\.1\.tar\.gz"\nsha256 = "newsha"/);
  assert.match(updated, /\[resources\.sources\.assets\]\nurl = "https:\/\/example\.com\/assets\.tar\.gz"\nsha256 = "keepme"/);
});

test('history saveRun, listRuns, getRun, and truncateLog work safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-test-'));
  try {
    assert.equal(truncateLog('abcdef', 3).endsWith('def'), true);

    const saved = await saveRun(tmpDir, {
      startedAt: '2026-12-09T10:00:00.000Z',
      finishedAt: '2026-12-09T10:05:00.000Z',
      queue: [
        { id: 'step-1', projectName: 'TribuManager', status: 'done', outcome: 'commit', durationMs: 5000 },
      ],
      logsByStep: { 'step-1': 'hello log' },
    });
    assert.ok(saved);

    const list = await listRuns(tmpDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, saved.id);
    assert.equal(list[0].commitsCount, 1);

    const loaded = await getRun(tmpDir, saved.id);
    assert.equal(loaded.logsByStep['step-1'], 'hello log');

    assert.equal(await getRun(tmpDir, '../evil'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeWindowStats computes usedPercent and timeRemainingPercent accurately', () => {
  const now = Date.parse('2026-12-09T20:00:00.000Z');
  const fiveHour = computeWindowStats(
    { utilization_precise: 23.6, resets_at: '2026-12-09T22:30:00.000Z' },
    FIVE_HOURS_MS,
    now,
  );
  assert.equal(fiveHour.usedPercent, 24);
  assert.equal(fiveHour.timeRemainingPercent, 50);
  assert.equal(fiveHour.remainingMs, 2.5 * 3600 * 1000);

  const sevenDay = computeWindowStats(
    { utilization: 79, resets_at: '2026-12-10T20:00:00.000Z' },
    SEVEN_DAYS_MS,
    now,
  );
  assert.equal(sevenDay.usedPercent, 79);
  assert.equal(sevenDay.timeRemainingPercent, 14);

  const expired = computeWindowStats(
    { utilization: 10, resets_at: '2026-12-09T19:00:00.000Z' },
    FIVE_HOURS_MS,
    now,
  );
  assert.equal(expired.remainingMs, 0);
  assert.equal(expired.timeRemainingPercent, 0);
  assert.equal(computeWindowStats({ resets_at: 1e100 }, FIVE_HOURS_MS, now).resetsAt, null);
  assert.equal(computeWindowStats(null, FIVE_HOURS_MS, now), null);
});

test('parseAgyUsageJson and parseAgyModelsOutput parse agy CLI outputs accurately', () => {
  const now = Date.parse('2026-12-09T20:00:00.000Z');
  const rawUsage = JSON.stringify({
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-13T12:00:00Z' },
              { window: '5h', remaining_fraction: 0.97, reset_time: '2026-12-09T22:30:00Z' },
            ],
          },
        ],
      },
    },
  });
  const parsed = parseAgyUsageJson(rawUsage, now);
  assert.equal(parsed.available, true);
  assert.equal(parsed.fiveHour.usedPercent, 3);
  assert.equal(parsed.sevenDay.usedPercent, 50);

  const models = parseAgyModelsOutput(
    'Fetching available models...\ngemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-4-neon-high\tGemini 4 Neon (High)\n',
  );
  assert.deepEqual(models, [
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  ]);
});

test('token usage extraction, merging, and marker parsing work for claude and agy', () => {
  const claudeEntries = extractClaudeTokenEntries({
    modelUsage: {
      'claude-sonnet-5-5': {
        inputTokens: 100,
        outputTokens: 50,
        cacheReadInputTokens: 200,
        cacheCreationInputTokens: 25,
        thinkingTokens: 0,
        costUSD: 0.01,
      },
    },
  });
  assert.equal(claudeEntries.length, 1);
  assert.equal(claudeEntries[0].totalTokens, 375);

  const agyEntries = extractAgyTokenEntries(
    {
      event: 'result',
      result: {
        usage: { input_tokens: 1000, output_tokens: 20, thinking_tokens: 10, cache_read_tokens: 50, total_tokens: 1080 },
      },
    },
    'gemini-4-hydrogen-medium',
  );
  assert.equal(agyEntries.length, 1);
  assert.equal(agyEntries[0].totalTokens, 1080);

  const acc = {};
  mergeTokenUsage(acc, claudeEntries);
  mergeTokenUsage(acc, agyEntries);
  mergeTokenUsage(acc, agyEntries);
  assert.equal(acc['claude:claude-sonnet-5-5'].runs, 1);
  assert.equal(acc['agy:gemini-4-hydrogen-medium'].runs, 2);
  assert.equal(acc['agy:gemini-4-hydrogen-medium'].totalTokens, 2160);

  const marker = `${USAGE_MARKER}${JSON.stringify({ entries: agyEntries })}`;
  assert.deepEqual(parseUsageMarkerLine(marker), agyEntries);
  assert.equal(parseUsageMarkerLine('normal log line'), null);
});

test('removeRunLock deletes .auto-improve/run.lock and handles missing lock gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-lock-test-'));
  try {
    const lockDir = path.join(tmpDir, '.auto-improve');
    const lockPath = path.join(lockDir, 'run.lock');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(lockPath, '12345', 'utf8');

    const first = await removeRunLock(tmpDir);
    assert.deepEqual(first, { ok: true, existed: true });
    assert.equal(fs.existsSync(lockPath), false);

    const second = await removeRunLock(tmpDir);
    assert.deepEqual(second, { ok: true, existed: false });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateRequestSecurity blocks unexpected Host, invalid Origin, and non-JSON POSTs', () => {
  // GET légitime avec Host local
  assert.equal(
    validateRequestSecurity({ method: 'GET', headers: { host: '127.0.0.1:4100' } }, 4100),
    null,
  );
  assert.equal(
    validateRequestSecurity({ method: 'GET', headers: { host: 'localhost:4100' } }, 4100),
    null,
  );

  // DNS rebinding sur GET ou POST
  assert.deepEqual(
    validateRequestSecurity({ method: 'GET', headers: { host: 'evil.example:4100' } }, 4100),
    { status: 403, error: 'En-tête Host non autorisé.' },
  );
  assert.deepEqual(
    validateRequestSecurity({ method: 'GET', headers: {} }, 4100),
    { status: 403, error: 'En-tête Host non autorisé.' },
  );

  // POST légitime (127.0.0.1 et localhost, avec charset optionnel)
  assert.equal(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4100',
          origin: 'http://127.0.0.1:4100',
          'content-type': 'application/json',
        },
      },
      4100,
    ),
    null,
  );
  assert.equal(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: 'localhost:4100',
          origin: 'http://localhost:4100',
          'content-type': 'application/json; charset=utf-8',
        },
      },
      4100,
    ),
    null,
  );

  // CSRF : Origin tierce ou absente refusée
  assert.deepEqual(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4100',
          origin: 'https://evil.example',
          'content-type': 'text/plain',
        },
      },
      4100,
    ),
    { status: 403, error: 'Origine non autorisée.' },
  );
  assert.deepEqual(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4100',
          'content-type': 'application/json',
        },
      },
      4100,
    ),
    { status: 403, error: 'Origine non autorisée.' },
  );

  // Content-Type non JSON refusé sur POST
  assert.deepEqual(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4100',
          origin: 'http://127.0.0.1:4100',
          'content-type': 'text/plain',
        },
      },
      4100,
    ),
    { status: 415, error: 'Content-Type application/json requis.' },
  );

  // Hôtes supplémentaires (ex. Tailscale Serve)
  assert.equal(
    validateRequestSecurity(
      { method: 'GET', headers: { host: 'mon-pc.tail123.ts.net' } },
      4100,
      ['https://mon-pc.tail123.ts.net/'],
    ),
    null,
  );
  assert.equal(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: 'mon-pc.tail123.ts.net',
          origin: 'https://mon-pc.tail123.ts.net',
          'content-type': 'application/json',
        },
      },
      4100,
      ['mon-pc.tail123.ts.net'],
    ),
    null,
  );
  assert.deepEqual(
    validateRequestSecurity(
      {
        method: 'POST',
        headers: {
          host: 'mon-pc.tail123.ts.net',
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
      },
      4100,
      ['mon-pc.tail123.ts.net'],
    ),
    { status: 403, error: 'Origine non autorisée.' },
  );
});

test('loadProjects and getProjectStatus handle valid files and missing project directories', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-projects-test-'));
  try {
    const projectsFile = path.join(tmpDir, 'projects.json');
    const sample = [{ id: 'demo', name: 'Demo', path: path.join(tmpDir, 'missing-repo') }];
    fs.writeFileSync(projectsFile, JSON.stringify(sample), 'utf8');

    const [loaded] = loadProjects(projectsFile);
    assert.deepEqual({ id: loaded.id, name: loaded.name, path: loaded.path }, sample[0]);
    assert.equal(loaded.deployType, 'none');
    assert.deepEqual(loadProjects(path.join(tmpDir, 'absent.json')), []);

    const status = await getProjectStatus(sample[0]);
    assert.equal(status.exists, false);
    assert.equal(status.error, `Dossier introuvable : ${sample[0].path}`);

    fs.mkdirSync(sample[0].path);
    const unprepared = await getProjectStatus(sample[0]);
    assert.equal(unprepared.exists, false);
    assert.match(unprepared.error, /non préparé/);
    assert.equal(status.id, 'demo');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ensureMainBranch, getGitStatus, and getHeadSha handle non-git dirs and branch switching', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-git-test-'));
  const git = (args) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' });
  try {
    // Dossier non-git
    assert.equal(await getHeadSha(tmpDir), null);
    assert.equal((await ensureMainBranch(tmpDir)).ok, false);
    assert.deepEqual(await getGitStatus(tmpDir), {
      branch: '?',
      dirty: false,
      ahead: 0,
      recentCommits: [],
      remoteUrl: '',
    });

    // Initialisation d'un dépôt git sur main avec un commit
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, 'README.md'), 'hello\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init commit']);

    const sha = await getHeadSha(tmpDir);
    assert.match(sha, /^[0-9a-f]{40}$/);

    const cleanStatus = await getGitStatus(tmpDir);
    assert.equal(cleanStatus.branch, 'main');
    assert.equal(cleanStatus.dirty, false);
    assert.equal(cleanStatus.recentCommits.length, 1);
    assert.match(cleanStatus.recentCommits[0], /init commit/);

    assert.deepEqual(await ensureMainBranch(tmpDir), {
      ok: true,
      branch: 'main',
      switched: false,
    });

    // Passage sur une autre branche, puis test dirty vs clean autoCheckout
    git(['checkout', '-b', 'feature']);
    const noSwitch = await ensureMainBranch(tmpDir, { autoCheckout: false });
    assert.equal(noSwitch.ok, false);
    assert.equal(noSwitch.branch, 'feature');

    const dirtyFile = path.join(tmpDir, 'dirty.txt');
    fs.writeFileSync(dirtyFile, 'wip\n', 'utf8');
    assert.equal((await getGitStatus(tmpDir)).dirty, true);

    const dirtyCheck = await ensureMainBranch(tmpDir, { autoCheckout: true });
    assert.equal(dirtyCheck.ok, false);
    assert.match(dirtyCheck.error, /modifications locales/);

    fs.unlinkSync(dirtyFile);
    const switched = await ensureMainBranch(tmpDir, { autoCheckout: true });
    assert.deepEqual(switched, {
      ok: true,
      branch: 'main',
      switched: true,
      previousBranch: 'feature',
    });

    // Une révision détachée conserve un SHA, mais ne satisfait pas le contrôle de branche.
    git(['checkout', '--detach', sha]);
    assert.equal(await getHeadSha(tmpDir), sha);
    assert.equal((await getGitStatus(tmpDir)).branch, 'HEAD');
    assert.deepEqual(await ensureMainBranch(tmpDir), {
      ok: false,
      branch: 'HEAD',
      error: 'Branche active "HEAD" au lieu de "main". Toutes les modifications doivent se faire sur "main" (modifiable dans Configuration).',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fetchWithRetry retries transient failures and throws when retries are exhausted', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0;
    const retryAttempts = [];
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 503 };
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('archive').buffer };
    };

    const body = await fetchWithRetry('https://example.test/archive.tar.gz', {
      retries: 3,
      delayMs: 1,
      onRetry: (attempt) => retryAttempts.push(attempt),
    });
    assert.equal(body.toString(), 'archive');
    assert.equal(calls, 2);
    assert.deepEqual(retryAttempts, [1]);

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    await assert.rejects(
      () => fetchWithRetry('https://example.test/fail.tar.gz', { retries: 2, delayMs: 1 }),
      /network down/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('deployYnh validates app name, repo URL, and ynhPath before running commands', async () => {
  const logs = [];
  const appendLog = (_stepId, msg) => logs.push(msg);

  const badApp = await deployYnh(
    { id: 'bad app!', path: os.tmpdir(), ynhPath: os.tmpdir() },
    '1.0.0',
    'step-1',
    { appendLog, setActiveChild: () => {} },
  );
  assert.equal(badApp.outcome, 'échec');
  assert.match(badApp.detail, /Nom d'app YunoHost invalide/);

  const badUrl = await deployYnh(
    { id: 'solocial', path: os.tmpdir(), ynhPath: os.tmpdir(), ynhRepoUrl: 'http://insecure.example/repo' },
    '1.0.0',
    'step-1',
    { appendLog, setActiveChild: () => {} },
  );
  assert.deepEqual(badUrl, { outcome: 'échec', detail: 'ynhRepoUrl invalide' });

  const quotedUrl = await deployYnh(
    { id: 'solocial', path: os.tmpdir(), ynhPath: os.tmpdir(), ynhRepoUrl: "https://example.test/repo';id;'" },
    '1.0.0',
    'step-1',
    { appendLog, setActiveChild: () => {} },
  );
  assert.deepEqual(quotedUrl, { outcome: 'échec', detail: 'ynhRepoUrl invalide' });

  const badSshHost = await deployYnh(
    { id: 'solocial', path: os.tmpdir(), ynhPath: os.tmpdir(), ynhSshHost: '-oProxyCommand=evil' },
    '1.0.0',
    'step-1',
    { appendLog, setActiveChild: () => {} },
  );
  assert.deepEqual(badSshHost, { outcome: 'échec', detail: 'ynhSshHost invalide' });

  const missingPath = await deployYnh(
    { id: 'solocial', path: os.tmpdir(), ynhPath: path.join(os.tmpdir(), 'non-existent-ynh-dir-xyz') },
    '1.0.0',
    'step-1',
    { appendLog, setActiveChild: () => {} },
  );
  assert.deepEqual(missingPath, { outcome: 'échec', detail: 'Dépôt YunoHost introuvable' });
  assert.equal(logs.some((l) => l.includes('Dépôt YunoHost introuvable')), true);
});

test('token-usage edge cases and createStreamJsonPrinter work for claude and agy', () => {
  assert.deepEqual(extractClaudeTokenEntries(null), []);
  const fallbackClaude = extractClaudeTokenEntries(
    {
      usage: {
        input_tokens: 40,
        output_tokens: 10,
        output_tokens_details: { thinking_tokens: 5 },
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 3,
      },
      total_cost_usd: 0.004,
    },
    'claude-sonnet-4-6',
  );
  assert.equal(fallbackClaude.length, 1);
  assert.equal(fallbackClaude[0].model, 'claude-sonnet-4-6');
  assert.equal(fallbackClaude[0].totalTokens, 60);
  assert.equal(fallbackClaude[0].costUsd, 0.004);

  assert.deepEqual(extractAgyTokenEntries({}), []);
  assert.deepEqual(extractAgyTokenEntries({ usage: { input_tokens: 0, output_tokens: 0 } }), []);
  const directAgy = extractAgyTokenEntries({ usage: { input_tokens: 12, output_tokens: 8 } }, 'gemini-4');
  assert.equal(directAgy[0].totalTokens, 20);

  assert.equal(parseUsageMarkerLine(`${USAGE_MARKER}{bad-json`), null);
  assert.equal(parseUsageMarkerLine(`${USAGE_MARKER}{"entries":"not-array"}`), null);

  // Streaming Claude (morcelé sur plusieurs chunks + ligne brute + erreur + usage)
  const claudeOut = [];
  const claudeUsage = [];
  const claudePrinter = createStreamJsonPrinter({
    provider: 'claude',
    model: 'sonnet',
    onText: (t) => claudeOut.push(t),
    onUsageEntries: (e) => claudeUsage.push(...e),
  });
  claudePrinter.push('ligne brute\n{"type":"assistant","message":{"content":[{"type":"text","text":"Bonjour"},');
  claudePrinter.push('{"type":"tool_use","name":"Read"}]}}\n');
  claudePrinter.push('{"type":"result","is_error":true,"result":"boom","usage":{"input_tokens":5,"output_tokens":2}}');
  claudePrinter.flush();

  assert.deepEqual(claudeOut, ['ligne brute\n', 'Bonjour\n', '[outil] Read\n', '\nErreur : boom\n']);
  assert.equal(claudeUsage.length, 1);
  assert.equal(claudeUsage[0].totalTokens, 7);

  // Streaming Agy
  const agyOut = [];
  const agyUsage = [];
  const agyPrinter = createStreamJsonPrinter({
    provider: 'agy',
    model: 'gemini-4-hydrogen-medium',
    onText: (t) => agyOut.push(t),
    onUsageEntries: (e) => agyUsage.push(...e),
  });
  agyPrinter.push('{"event":"step_update","step_update":{"text_delta":"Salut "}}\n');
  agyPrinter.push('{"event":"step_update","step_update":{"step_type":"tool_call","state":"ACTIVE","tool_name":"grep"}}\n');
  agyPrinter.push('{"event":"result","result":{"error":"rate limit","usage":{"input_tokens":10,"output_tokens":5}}}\n');
  agyPrinter.flush();

  assert.deepEqual(agyOut, ['Salut ', '\n[outil] grep\n', '\nErreur : rate limit\n']);
  assert.equal(agyUsage.length, 1);
  assert.equal(agyUsage[0].totalTokens, 15);

  // Caractères UTF-8 multi-octets coupés entre deux chunks Buffer
  const utf8Out = [];
  const utf8Printer = createStreamJsonPrinter({
    provider: 'claude',
    model: 'sonnet',
    onText: (t) => utf8Out.push(t),
  });
  const payload = Buffer.from('{"type":"assistant","message":{"content":[{"type":"text","text":"Résumé — café"}]}}\n', 'utf8');
  const splitAt = payload.indexOf(0xc3) + 1;
  utf8Printer.push(payload.subarray(0, splitAt));
  utf8Printer.push(payload.subarray(splitAt));
  utf8Printer.flush();
  assert.deepEqual(utf8Out, ['Résumé — café\n']);
});

test('parseGithubStatusResults reports errors from both gh issue list and gh pr list', () => {
  const okIssues = { status: 0, stdout: '[{"number":1,"title":"Bug"}]', stderr: '' };
  const okPrs = { status: 0, stdout: '[{"number":2,"title":"Fix"}]', stderr: '' };

  assert.deepEqual(parseGithubStatusResults(okIssues, okPrs), {
    issues: [{ number: 1, title: 'Bug' }],
    prs: [{ number: 2, title: 'Fix' }],
    ghError: null,
  });

  const failedPrs = { status: 1, stdout: '', stderr: 'gh pr list failed' };
  const prErrRes = parseGithubStatusResults(okIssues, failedPrs);
  assert.equal(prErrRes.issues.length, 1);
  assert.deepEqual(prErrRes.prs, []);
  assert.equal(prErrRes.ghError, 'gh pr list failed');

  const badJsonIssues = { status: 0, stdout: '{not-json', stderr: '' };
  const badRes = parseGithubStatusResults(badJsonIssues, failedPrs);
  assert.deepEqual(badRes.issues, []);
  assert.deepEqual(badRes.prs, []);
  assert.equal(badRes.ghError, 'Réponse JSON invalide pour gh issue list | gh pr list failed');

  const nonArrayIssues = { status: 0, stdout: '{"items":[]}', stderr: '' };
  const fallbackErrPrs = { status: 1, stdout: '', stderr: '' };
  const extraRes = parseGithubStatusResults(nonArrayIssues, fallbackErrPrs);
  assert.deepEqual(extraRes.issues, []);
  assert.deepEqual(extraRes.prs, []);
  assert.equal(
    extraRes.ghError,
    'Réponse JSON inattendue pour gh issue list | gh pr list indisponible',
  );
});

test('getProjectStatus reads tasks, state, lock, and package version for existing projects', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-project-status-'));
  const git = (args) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' });
  try {
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, 'README.md'), 'hello\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);

    fs.mkdirSync(path.join(tmpDir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'scripts', 'auto-improve', 'run.mjs'), '', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'scripts', 'auto-improve', 'tasks.json'),
      JSON.stringify([
        { id: 'task-1', title: 'Première' },
        { id: 'task-2', title: 'Deuxième' },
      ]),
      'utf8',
    );

    const history = Array.from({ length: 12 }, (_, idx) => ({
      id: idx % 2 === 0 ? 'task-1' : 'task-2',
      run: idx + 1,
    }));
    fs.mkdirSync(path.join(tmpDir, '.auto-improve'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.auto-improve', 'state.json'),
      JSON.stringify({ next: 3, history }),
      'utf8',
    );
    fs.writeFileSync(path.join(tmpDir, '.auto-improve', 'run.lock'), '999', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.2.3' }), 'utf8');

    const ynhStatus = await getProjectStatus({
      id: 'solocial',
      name: 'Solocial',
      path: tmpDir,
      deployType: 'yunohost',
    });
    assert.equal(ynhStatus.exists, true);
    assert.equal(ynhStatus.branch, 'main');
    assert.equal(ynhStatus.hasLock, true);
    assert.equal(ynhStatus.currentVersion, '1.2.3');
    assert.equal(ynhStatus.tasksCount, 2);
    assert.equal(ynhStatus.nextTask?.id, 'task-2');
    assert.equal(ynhStatus.tasks[0].isNext, false);
    assert.equal(ynhStatus.tasks[1].isNext, true);
    assert.equal(ynhStatus.tasks[0].lastRun?.run, 11);
    assert.equal(ynhStatus.history.length, 10);
    assert.equal(ynhStatus.history[0].run, 12);

    fs.rmSync(path.join(tmpDir, 'scripts', 'auto-improve', 'tasks.json'), { force: true });
    fs.rmSync(path.join(tmpDir, '.auto-improve'), { recursive: true, force: true });
    const plainStatus = await getProjectStatus({
      id: 'plain',
      name: 'Plain',
      path: tmpDir,
    });
    assert.equal(plainStatus.hasLock, false);
    assert.equal(plainStatus.currentVersion, null);
    assert.equal(plainStatus.tasksCount, 0);
    assert.equal(plainStatus.nextTask, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getProjectStatus ne conserve pas retrying/tried obsolètes dans le cache GitHub', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-project-cache-'));
  const git = (args) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' });
  const exec = childProcess.execFile;
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    const out = args[0] === 'issue'
      ? JSON.stringify([{ number: 7, title: 'Bug', labels: [{ name: 'source:auto-improve' }], url: 'https://example.test/7' }])
      : '[]';
    queueMicrotask(() => cb(null, out, ''));
  });
  syncBuiltinESMExports();
  try {
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, 'README.md'), 'hello\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    fs.mkdirSync(path.join(tmpDir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'scripts', 'auto-improve', 'run.mjs'), '', 'utf8');
    fs.mkdirSync(path.join(tmpDir, '.auto-improve'), { recursive: true });

    const stateFile = path.join(tmpDir, '.auto-improve', 'state.json');
    fs.writeFileSync(stateFile, JSON.stringify({
      next: 0,
      history: [{ id: 'issue-7', outcome: 'échec', detail: 'tests' }],
    }), 'utf8');

    const project = { id: 'cache-test', name: 'Cache', path: tmpDir };
    const first = await getProjectStatus(project, {}, { cacheTtlMs: 60000 });
    assert.ok(first.openIssues[0].retrying);
    assert.equal(first.openIssues[0].tried, undefined);

    fs.writeFileSync(stateFile, JSON.stringify({
      next: 0,
      history: [
        { id: 'issue-7', outcome: 'échec', detail: 'tests' },
        { id: 'issue-7', outcome: 'commit', detail: 'fix' },
      ],
    }), 'utf8');

    const second = await getProjectStatus(project, {}, { cacheTtlMs: 60000 });
    assert.equal(second.openIssues[0].retrying, undefined);
    assert.equal(second.openIssues[0].tried?.outcome, 'commit');
  } finally {
    fakeExec.mock.restore();
    syncBuiltinESMExports();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getProjectStatus déduplique les lectures concurrentes dans cachedStatus', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-project-dedup-'));
  const git = (args) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' });
  const exec = childProcess.execFile;
  let ghCalls = 0;
  let releaseGh;
  const ghGate = new Promise((resolve) => { releaseGh = resolve; });
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    ghCalls += 1;
    const out = args[0] === 'issue'
      ? JSON.stringify([{ number: 11, title: 'Concurrent', labels: [{ name: 'source:auto-improve' }], url: 'https://example.test/11' }])
      : '[]';
    ghGate.then(() => cb(null, out, ''));
  });
  syncBuiltinESMExports();
  try {
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, 'README.md'), 'hello\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    fs.mkdirSync(path.join(tmpDir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'scripts', 'auto-improve', 'run.mjs'), '', 'utf8');
    fs.mkdirSync(path.join(tmpDir, '.auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.auto-improve', 'state.json'), JSON.stringify({ next: 0, history: [] }), 'utf8');

    const project = { id: 'dedup-test', name: 'Dedup', path: tmpDir };
    const p1 = getProjectStatus(project, {}, { cacheTtlMs: 60000 });
    while (ghCalls < 2) await new Promise((r) => setTimeout(r, 5));
    const p2 = getProjectStatus(project, {}, { cacheTtlMs: 60000 });
    await new Promise((r) => setTimeout(r, 20));
    releaseGh();
    const [first, second] = await Promise.all([p1, p2]);

    assert.equal(ghCalls, 2);
    assert.equal(first.openIssues[0].number, 11);
    assert.equal(second.openIssues[0].number, 11);
  } finally {
    releaseGh();
    fakeExec.mock.restore();
    syncBuiltinESMExports();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getProjectStatus isole deploymentCache par projet dans un même dossier et invalide par chemin', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-same-path-'));
  const git = (args) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' });
  const exec = childProcess.execFile;
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    cb(null, '[]', '');
  });
  syncBuiltinESMExports();
  try {
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, 'README.md'), 'hello\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    fs.mkdirSync(path.join(tmpDir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'scripts', 'auto-improve', 'run.mjs'), '', 'utf8');
    fs.mkdirSync(path.join(tmpDir, '.auto-improve'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.auto-improve', 'state.json'), JSON.stringify({ next: 0, history: [] }), 'utf8');

    const projA = { id: 'proj-a', name: 'A', path: tmpDir, deployType: 'github-workflow', workflow: 'ci.yml' };
    const projB = { id: 'proj-b', name: 'B', path: tmpDir, deployType: 'github-workflow', workflow: 'release.yml' };
    const [statusA, statusB] = await Promise.all([
      getProjectStatus(projA, {}, { cacheTtlMs: 60000 }),
      getProjectStatus(projB, {}, { cacheTtlMs: 60000 }),
    ]);

    assert.equal(statusA.deployment?.workflow, 'ci.yml');
    assert.equal(statusB.deployment?.workflow, 'release.yml');

    invalidateProjectStatusCache(tmpDir);
    const afterInvalidate = await getProjectStatus({ ...projA, workflow: 'hotfix.yml' }, {}, { cacheTtlMs: 60000 });
    assert.equal(afterInvalidate.deployment?.workflow, 'hotfix.yml');
  } finally {
    fakeExec.mock.restore();
    syncBuiltinESMExports();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getGitStatus counts ahead commits and caps recentCommits, and ensureMainBranch fails if main is absent', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-git-ahead-'));
  const remoteDir = path.join(baseDir, 'remote.git');
  const repoDir = path.join(baseDir, 'repo');
  const git = (args, cwd = repoDir) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  try {
    execFileSync('git', ['init', '--bare', remoteDir], { stdio: 'ignore' });
    fs.mkdirSync(repoDir);
    git(['init', '-b', 'master']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);

    for (let i = 1; i <= 6; i++) {
      fs.writeFileSync(path.join(repoDir, 'file.txt'), `v${i}\n`, 'utf8');
      git(['add', 'file.txt']);
      git(['commit', '-m', `commit ${i}`]);
    }

    const noMain = await ensureMainBranch(repoDir, { autoCheckout: true });
    assert.equal(noMain.ok, false);
    assert.equal(noMain.branch, 'master');
    assert.match(noMain.error, /Impossible de basculer/);

    git(['remote', 'add', 'origin', remoteDir]);
    git(['push', '-u', 'origin', 'master']);
    fs.writeFileSync(path.join(repoDir, 'file.txt'), 'v7\n', 'utf8');
    git(['add', 'file.txt']);
    git(['commit', '-m', 'commit 7']);

    const status = await getGitStatus(repoDir);
    assert.equal(status.branch, 'master');
    assert.equal(status.ahead, 1);
    assert.equal(status.recentCommits.length, 5);
    assert.match(status.recentCommits[0], /commit 7/);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('deployGithubWorkflow, deployYnh, and updateYnhManifest handle branch, dirty, tag, and EOF manifest cases', async () => {
  const eofManifest = `version = "0.1.0~ynh1"

[resources.sources.main]
url = "https://example.com/old.tar.gz"
sha256 = "old"
`;
  const updatedEof = updateYnhManifest(
    eofManifest,
    '0.2.0',
    'https://github.com/znvcx/solocial/archive/refs/tags/v0.2.0.tar.gz',
    'abc123',
  );
  assert.match(updatedEof, /version = "0\.2\.0~ynh1"/);
  assert.match(updatedEof, /url = "https:\/\/github\.com\/znvcx\/solocial\/archive\/refs\/tags\/v0\.2\.0\.tar\.gz"\nsha256 = "abc123"/);

  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-checks-'));
  const appDir = path.join(baseDir, 'app');
  const ynhDir = path.join(baseDir, 'ynh');
  const logs = [];
  const ctx = {
    appendLog: (_stepId, msg) => logs.push(msg),
    setActiveChild: () => {},
  };
  const initRepo = (dir, branch = 'main') => {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-b', branch], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'README.md'), 'init\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  };

  try {
    initRepo(appDir, 'feature');
    initRepo(ynhDir, 'feature');

    const wfNoWorkflow = await deployGithubWorkflow({ id: 'demo', name: 'Demo', path: appDir }, 'step-1', ctx);
    assert.equal(wfNoWorkflow.outcome, 'échec');
    assert.match(wfNoWorkflow.detail, /Workflow GitHub Actions non configuré/);

    const wfWrongBranch = await deployGithubWorkflow(
      { id: 'demo', name: 'Demo', path: appDir, workflow: 'deploy.yml' },
      'step-1',
      ctx,
    );
    assert.equal(wfWrongBranch.outcome, 'échec');
    assert.match(wfWrongBranch.detail, /Branche active "feature"/);

    const appWrongBranch = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir },
      '1.0.0',
      'step-1',
      ctx,
    );
    assert.equal(appWrongBranch.outcome, 'échec');
    assert.match(appWrongBranch.detail, /Branche active "feature"/);

    execFileSync('git', ['checkout', '-b', 'main'], { cwd: appDir, stdio: 'ignore' });
    const noRemote = await deployGithubWorkflow(
      { id: 'demo', name: 'Demo', path: appDir, workflow: 'deploy.yml' },
      'step-1',
      ctx,
    );
    assert.equal(noRemote.outcome, 'sauté');
    assert.match(noRemote.detail, /Impossible de vérifier la branche distante/);

    const ynhWrongBranch = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir },
      '1.0.0',
      'step-1',
      ctx,
    );
    assert.equal(ynhWrongBranch.outcome, 'échec');
    assert.match(ynhWrongBranch.detail, /^dépôt YunoHost : Branche active "feature"/);

    execFileSync('git', ['checkout', '-b', 'main'], { cwd: ynhDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(ynhDir, 'dirty.txt'), 'wip\n', 'utf8');
    const ynhDirty = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir },
      '1.0.0',
      'step-1',
      ctx,
    );
    assert.deepEqual(ynhDirty, { outcome: 'échec', detail: 'Dépôt YunoHost non propre' });

    fs.unlinkSync(path.join(ynhDir, 'dirty.txt'));
    fs.writeFileSync(path.join(appDir, 'README.md'), 'wip\n', 'utf8');
    const appDirty = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir },
      '1.0.0',
      'step-1',
      ctx,
    );
    assert.deepEqual(appDirty, { outcome: 'échec', detail: 'Dépôt projet non propre' });

    execFileSync('git', ['checkout', '--', 'README.md'], { cwd: appDir, stdio: 'ignore' });
    for (const cwd of [appDir, ynhDir]) {
      execFileSync('git', ['remote', 'add', 'origin', cwd], { cwd, stdio: 'ignore' });
    }
    execFileSync('git', ['tag', 'v1.0.0'], { cwd: appDir, stdio: 'ignore' });
    const existingTag = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir },
      '1.0.0',
      'step-1',
      ctx,
    );
    assert.deepEqual(existingTag, { outcome: 'échec', detail: 'Tag v1.0.0 déjà existant' });

    const missingManifest = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir, githubRepo: 'znvcx/solocial' },
      '1.0.1',
      'step-1',
      ctx,
    );
    assert.deepEqual(missingManifest, { outcome: 'échec', detail: 'manifest.toml introuvable dans le dépôt YunoHost' });

    assert.equal(hasYnhManifestFields(eofManifest), true);
    assert.equal(hasYnhManifestFields('version = "0.1.0~ynh1"\n[resources.sources.assets]\nurl = "x"\nsha256 = "y"\n'), false);
    assert.equal(hasYnhManifestFields('version = "0.1.0~ynh1"\n[resources.sources.main]\nurl = "x"\n'), false);

    fs.writeFileSync(path.join(ynhDir, 'manifest.toml'), 'version = "0.1.0~ynh1"\n', 'utf8');
    execFileSync('git', ['add', 'manifest.toml'], { cwd: ynhDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'manifest incomplet'], { cwd: ynhDir, stdio: 'ignore' });
    const invalidManifest = await deployYnh(
      { id: 'solocial', name: 'Solocial', path: appDir, ynhPath: ynhDir, githubRepo: 'znvcx/solocial' },
      '1.0.1',
      'step-1',
      ctx,
    );
    assert.deepEqual(invalidManifest, { outcome: 'échec', detail: 'manifest.toml invalide dans le dépôt YunoHost' });
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('deployYnh relit et revalide manifest.toml juste avant écriture', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const origExists = fs.existsSync;
  const origRead = fs.readFileSync;
  const origWrite = fs.writeFileSync;
  const origExecFile = childProcess.execFile;
  const origSpawn = childProcess.spawn;
  const origFetch = globalThis.fetch;
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-paquet-'));
  const appSha = 'a'.repeat(40);
  const firstRelease = 'b'.repeat(40);
  const secondRelease = 'c'.repeat(40);
  const packageSha = 'd'.repeat(40);
  let remote = appSha;
  let failSsh = true;
  let releases = 0;
  let installations = 0;

  let manifest = 'version = "1.0.0~ynh1"\ndescription = "Ancienne"\n[resources.sources.main]\nurl = "old"\nsha256 = "old"\n';
  fs.existsSync = (file) => !String(file).endsWith('package-lock.json') && !String(file).endsWith('changelog.mjs');
  fs.readFileSync = (file, ...args) => {
    if (String(file).endsWith('manifest.toml')) return manifest;
    if (String(file).endsWith('package.json')) return '{"version":"1.0.0"}';
    return origRead(file, ...args);
  };
  fs.writeFileSync = (file, content, ...args) => {
    if (String(file).endsWith('manifest.toml')) manifest = content;
    else if (!String(file).endsWith('package.json')) origWrite(file, content, ...args);
  };
  childProcess.execFile = (cmd, args, { cwd }, cb) => {
    const ref = args.at(-1);
    if (args.includes('--abbrev-ref')) cb(null, 'main\n');
    else if (args.includes('--git-common-dir')) cb(null, gitDir);
    else if (args[0] === 'remote') cb(null, cwd === 'app' ? 'https://github.com/org/app' : 'https://github.com/org/app_ynh');
    else if (args[0] === 'ls-remote' && args.includes('--exit-code')) cb(null, `${remote}\t${ref}\n`);
    else if (args.includes('-q') || args.includes('--error-unmatch')) cb({ code: 1 });
    else if (args[0] === 'rev-parse') cb(null, cwd === 'ynh' ? packageSha : remote);
    else if (cmd === 'ssh' && args.at(-1).includes('current_revision')) cb(null, packageSha);
    else cb(null, '');
  };
  childProcess.spawn = (cmd, args, { cwd }) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
    });
    queueMicrotask(() => {
      if (cmd === 'git' && args[0] === 'push' && cwd === 'app') remote = releases ? secondRelease : firstRelease;
      if (cmd === 'gh' && args[0] === 'release') releases += 1;
      if (cmd === 'ssh') {
        installations += 1;
        assert.match(args.at(-1), new RegExp('/tree/' + packageSha));
      }
      child.emit('close', cmd === 'ssh' && failSsh ? 1 : 0);
    });
    return child;
  };
  syncBuiltinESMExports();

  try {
    const project = { id: 'app', name: 'App', path: 'app', ynhPath: 'ynh', githubRepo: 'org/app', deployType: 'yunohost' };
    const ctx = { appendLog() {}, setActiveChild() {} };
    globalThis.fetch = async () => {
      manifest = manifest.replace('Ancienne', 'Modifiée pendant release');
      return { ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer };
    };
    const res = await deployYnh(
      project,
      '1.0.1',
      'step-1',
      ctx,
    );
    assert.equal(res.outcome, 'publié');
    assert.match(manifest, /version = "1\.0\.1~ynh1"/);
    assert.ok(manifest.includes('Modifiée pendant release'));
    const manual = await deploymentStatus(project);
    assert.equal(manual.published.sha, firstRelease);
    assert.equal(manual.lastDeploy, null);
    assert.equal(manual.eligible, false);
    assert.equal((await deployYnh(project, '1.0.2', 'step-1', ctx)).outcome, 'sauté');

    const sshProject = { ...project, ynhSshHost: 'deploy@example.test' };
    assert.equal((await deploymentStatus(sshProject)).code, 'retry');
    assert.equal((await deployYnh(sshProject, null, 'step-1', ctx)).outcome, 'échec');
    assert.equal((await deploymentStatus(sshProject)).lastDeploy, null);
    failSsh = false;
    assert.equal((await deployYnh(sshProject, null, 'step-1', ctx)).outcome, 'déployé');
    assert.equal((await deploymentStatus(sshProject)).lastDeploy.sha, firstRelease);
    assert.equal(installations, 2);
    assert.equal(releases, 1);

    remote = 'e'.repeat(40);
    manifest = 'version = "1.0.0~ynh1"\n[resources.sources.main]\nurl = "old"\nsha256 = "old"\n';
    globalThis.fetch = async () => {
      manifest = 'version = "1.0.0~ynh1"\n';
      return { ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer };
    };
    const invalidated = await deployYnh(
      sshProject,
      '1.0.2',
      'step-1',
      ctx,
    );
    assert.deepEqual(invalidated, { outcome: 'échec', detail: 'manifest.toml invalide dans le dépôt YunoHost' });
    assert.equal((await deploymentStatus(sshProject)).lastDeploy.sha, firstRelease);
  } finally {
    fs.existsSync = origExists;
    fs.readFileSync = origRead;
    fs.writeFileSync = origWrite;
    childProcess.execFile = origExecFile;
    childProcess.spawn = origSpawn;
    globalThis.fetch = origFetch;
    syncBuiltinESMExports();
    fs.rmSync(gitDir, { recursive: true, force: true });
  }
});

test('deployYnh confirme la version via yunohost app info si current_revision est vide', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const origExists = fs.existsSync;
  const origRead = fs.readFileSync;
  const origWrite = fs.writeFileSync;
  const origExecFile = childProcess.execFile;
  const origSpawn = childProcess.spawn;
  const origFetch = globalThis.fetch;
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-paquet-info-'));
  const appSha = 'a'.repeat(40);
  const releaseSha = 'b'.repeat(40);
  const packageSha = 'd'.repeat(40);
  let remote = appSha;
  let currentRevision = '';
  let infoVersion = '1.0.1~ynh1';
  const logs = [];

  let manifest = 'version = "1.0.0~ynh1"\n[resources.sources.main]\nurl = "old"\nsha256 = "old"\n';
  fs.existsSync = (file) => !String(file).endsWith('package-lock.json') && !String(file).endsWith('changelog.mjs');
  fs.readFileSync = (file, ...args) => {
    if (String(file).endsWith('manifest.toml')) return manifest;
    if (String(file).endsWith('package.json')) return '{"version":"1.0.0"}';
    return origRead(file, ...args);
  };
  fs.writeFileSync = (file, content, ...args) => {
    if (String(file).endsWith('manifest.toml')) manifest = content;
    else if (!String(file).endsWith('package.json')) origWrite(file, content, ...args);
  };
  childProcess.execFile = (cmd, args, { cwd }, cb) => {
    const ref = args.at(-1);
    if (args.includes('--abbrev-ref')) cb(null, 'main\n');
    else if (args.includes('--git-common-dir')) cb(null, gitDir);
    else if (args[0] === 'remote') cb(null, cwd === 'app' ? 'https://github.com/org/app' : 'https://github.com/org/app_ynh');
    else if (args[0] === 'ls-remote' && args.includes('--exit-code')) cb(null, `${remote}\t${ref}\n`);
    else if (args.includes('-q') || args.includes('--error-unmatch')) cb({ code: 1 });
    else if (args[0] === 'rev-parse') cb(null, cwd === 'ynh' ? packageSha : remote);
    else if (cmd === 'ssh' && args.at(-1).includes('current_revision')) cb(null, currentRevision);
    else if (cmd === 'ssh' && args.at(-1).includes('app info')) cb(null, JSON.stringify({ id: 'app', version: infoVersion }));
    else cb(null, '');
  };
  childProcess.spawn = (cmd, args, { cwd }) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
    });
    queueMicrotask(() => {
      if (cmd === 'git' && args[0] === 'push' && cwd === 'app') remote = releaseSha;
      child.emit('close', 0);
    });
    return child;
  };
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer });
  syncBuiltinESMExports();

  try {
    const project = {
      id: 'app', name: 'App', path: 'app', ynhPath: 'ynh',
      githubRepo: 'org/app', deployType: 'yunohost', ynhSshHost: 'deploy@example.test',
    };
    const ctx = { appendLog: (_id, msg) => logs.push(msg), setActiveChild() {} };

    // 1. current_revision vide + version différente -> échec non confirmé avec diagnostic
    infoVersion = '1.0.0~ynh1';
    const mismatch = await deployYnh(project, '1.0.1', 'step-1', ctx);
    assert.equal(mismatch.outcome, 'échec');
    assert.match(mismatch.detail, /Impossible de confirmer/);
    assert.match(logs.join(''), /1\.0\.0~ynh1/);

    // 2. Retry avec current_revision vide + version concordante -> confirmé
    infoVersion = '1.0.1~ynh1';
    const confirmed = await deployYnh(project, null, 'step-1', ctx);
    assert.equal(confirmed.outcome, 'déployé');
    const st = await deploymentStatus(project);
    assert.equal(st.lastDeploy.sha, releaseSha);
    assert.equal(st.lastDeploy.source, 'yunohost-ssh-version');

    // 3. current_revision non vide et différente du packageSha -> échec sans repli sur app info
    remote = 'e'.repeat(40);
    currentRevision = 'f'.repeat(40);
    const badRev = await deployYnh(project, '1.0.2', 'step-1', ctx);
    assert.equal(badRev.outcome, 'échec');
    assert.match(badRev.detail, /Impossible de confirmer/);
  } finally {
    fs.existsSync = origExists;
    fs.readFileSync = origRead;
    fs.writeFileSync = origWrite;
    childProcess.execFile = origExecFile;
    childProcess.spawn = origSpawn;
    syncBuiltinESMExports();
    globalThis.fetch = origFetch;
    fs.rmSync(gitDir, { recursive: true, force: true });
  }
});

test('token-usage handles empty modelUsage, missing totals, invalid merge entries, and prefixed markers', () => {
  const fallbackEmpty = extractClaudeTokenEntries(
    { modelUsage: {}, usage: { input_tokens: 3, output_tokens: 4 } },
    'sonnet',
  );
  assert.equal(fallbackEmpty.length, 1);
  assert.equal(fallbackEmpty[0].totalTokens, 7);

  const skipBadModel = extractClaudeTokenEntries({
    modelUsage: { bad: null, good: { inputTokens: 2 } },
  });
  assert.equal(skipBadModel.length, 1);
  assert.equal(skipBadModel[0].model, 'good');

  assert.deepEqual(extractAgyTokenEntries(null), []);
  const computedTotal = extractAgyTokenEntries(
    { usage: { input_tokens: 5, output_tokens: 3, thinking_tokens: 2, cache_read_tokens: 1 } },
    'gemini-4',
  );
  assert.equal(computedTotal[0].totalTokens, 11);

  const merged = mergeTokenUsage(null, [
    null,
    { inputTokens: 10 },
    { model: 'sonnet', inputTokens: 5, outputTokens: 2, totalTokens: 7 },
  ]);
  assert.deepEqual(Object.keys(merged), ['claude:sonnet']);
  assert.equal(merged['claude:sonnet'].runs, 1);
  assert.deepEqual(mergeTokenUsage({}, null), {});

  const prefixed = `2026-12-13 ${USAGE_MARKER}${JSON.stringify({ entries: computedTotal })}`;
  assert.deepEqual(parseUsageMarkerLine(prefixed), computedTotal);

  const agyOut = [];
  const printer = createStreamJsonPrinter({
    provider: 'agy',
    model: 'gemini-4',
    onText: (t) => agyOut.push(t),
  });
  printer.push('\n   \n{"event":"step_update","step_update":{"step_type":"tool_call","state":"DONE","tool_name":"read"}}\n');
  printer.push('   ');
  printer.flush();
  assert.deepEqual(agyOut, []);
});

test('Codex : arguments, modèles, quota et tokens', () => {
  const args = codexExecArgs('gpt-6.2-sol:high', 'read-only');
  assert.equal(args[args.indexOf('--model') + 1], 'gpt-6.2-sol');
  assert.ok(args.includes('model_reasoning_effort=high'));
  assert.equal(args.at(-1), '-');

  const models = parseCodexModels({
    data: [
      { model: 'gpt-x', displayName: 'GPT-X', supportedReasoningEfforts: [{ reasoningEffort: 'xhigh' }, { reasoningEffort: 'ultra' }] },
      { model: 'cache', hidden: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
    ],
  });
  assert.deepEqual(models, [{ id: 'gpt-x:xhigh', label: 'GPT-X (XHigh)' }]);

  const usage = parseCodexRateLimits({
    rateLimits: { primary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: 1_800_000_000 }, secondary: null },
  });
  assert.equal(usage.fiveHour, null);
  assert.equal(usage.sevenDay.usedPercent, 25);
  assert.equal(parseCodexRateLimits({}).available, false);

  const seen = [];
  let text = '';
  const printer = createStreamJsonPrinter({
    provider: 'codex',
    model: 'gpt-x:low',
    onText: (t) => { text += t; },
    onUsageEntries: (e) => seen.push(...e),
  });
  printer.push('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n');
  printer.push('{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":60,"output_tokens":30,"reasoning_output_tokens":10}}\n');
  printer.flush();
  assert.equal(text, 'ok\n');
  assert.deepEqual(
    [seen[0].inputTokens, seen[0].cacheReadTokens, seen[0].outputTokens, seen[0].thinkingTokens, seen[0].totalTokens],
    [40, 60, 20, 10, 130],
  );
});

test('chaque modèle connu a une fiche complète, quel que soit l’effort', async () => {
  await import('../public/model-info.js');
  const known = [...CLAUDE_MODELS, ...FALLBACK_AGY_MODELS, ...FALLBACK_CODEX_MODELS];
  for (const { id } of known) {
    const info = globalThis.modelInfo(id);
    assert.ok(info, `fiche manquante : ${id}`);
    for (const [key] of globalThis.MODEL_INFO_LABELS) assert.ok(info[key], `${id} : ${key} vide`);
  }
  assert.equal(globalThis.modelInfo('modele-inconnu'), null);
});

test('pilote : bascule seulement si épuisé, et quota proche de la remise à zéro', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  const usage = (used5, used7, in5 = 4 * 3600_000, in7 = 5 * 86400_000) => ({
    available: true,
    fiveHour: { usedPercent: used5, resetsAt: new Date(now + in5).toISOString(), timeRemainingPercent: 50 },
    sevenDay: { usedPercent: used7, resetsAt: new Date(now + in7).toISOString(), timeRemainingPercent: 30 },
  });
  assert.equal(suggestSwitch({ claude: usage(50, 20), codex: usage(0, 0) }, 'claude'), null);
  assert.equal(suggestSwitch({ claude: usage(99, 20), codex: usage(0, 0) }, 'claude'), null, 'on va jusqu’à 0 %');
  assert.equal(suggestSwitch({ claude: usage(100, 20), codex: usage(99, 10) }, 'claude').to, 'codex');
  assert.equal(suggestSwitch({ claude: usage(100, 20), codex: { available: false } }, 'claude'), null);
  assert.equal(stoppedByQuota(usage(97, 20), 'claude', '', 'Erreur : usage limit reached'), true);
  assert.equal(stoppedByQuota(usage(97, 20), 'claude', '', 'tests en échec'), false);
  assert.equal(stoppedByQuota(usage(50, 20), 'claude', '', 'ajout d’un rate limit'), false);
  assert.deepEqual(expiringQuotas({ claude: usage(10, 10) }, now), []);
  const [soon] = expiringQuotas({ claude: usage(98, 90, 30 * 60_000) }, now);
  assert.equal(soon.window, '5h', 'même 2 % restants valent la peine');
  assert.equal(nextExpiring([soon], [], {}), soon);
  assert.equal(nextExpiring([soon], [], { [soon.key]: 2 }), null, 'rien consommé : pas de boucle');
  assert.equal(nextExpiring([soon], [], { [soon.key]: 40 }), soon, 'il reste des tokens : on relance');
});

test('tâche coupée par le quota : reprise sur la même issue ou le travail entamé', () => {
  const [step] = buildQueue({ projects: ['solocial'], runIssues: true }, SAMPLE_PROJECTS);
  const redo = redoStep(step, 'codex', '=== Solocial : issue #12 ===');
  assert.deepEqual(redo.args.slice(1, 3), ['--issue', '12']);
  assert.equal(redo.provider, 'codex');
  assert.deepEqual(redoStep(redo, 'agy').triedEngines, ['claude', 'codex']);
  const resumed = redoStep(step, 'codex', 'Correctif refusé conservé : .auto-improve/patches/abc-1.patch');
  assert.deepEqual(resumed.args.slice(1, 3), ['--retry', 'abc-1']);
  assert.ok(step.args.includes('--issues'), 'l’étape d’origine reste intacte');
});

test('contre-expertise et nouvelle tentative : arguments de la file', () => {
  const [step] = buildQueue({ projects: ['solocial'], retryPatch: 'abc-1', review: true, reviewProvider: 'claude' }, SAMPLE_PROJECTS);
  assert.equal(step.kind, 'retry');
  assert.equal(step.review, 'codex', 'le relecteur ne peut pas être l’auteur');
  assert.deepEqual(step.args.slice(1, 3), ['--retry', 'abc-1']);
  switchEngine(step, 'codex');
  assert.equal(step.review, 'claude');
  assert.equal(step.args[step.args.indexOf('--provider') + 1], 'codex');
  const [plain] = buildQueue({ projects: ['solocial'], catalogIterations: 1 }, SAMPLE_PROJECTS);
  assert.ok(!plain.args.includes('--review'), 'désactivée par défaut');

  const [directIssue] = buildQueue({ projects: ['solocial'], specificIssue: 9 }, SAMPLE_PROJECTS);
  assert.ok(directIssue.args.includes('--no-pipeline'), 'bypass du pipeline activé par défaut');
  const [pipedIssue] = buildQueue({ projects: ['solocial'], specificIssue: 9, bypassPipeline: false }, SAMPLE_PROJECTS);
  assert.ok(pipedIssue.args.includes('--pipeline'), 'pipeline complet si bypass désactivé');
});

test('historique : un cycle coupé est récupéré et marqué interrompu', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-recover-'));
  const queue = [{ id: 'a', status: 'running' }, { id: 'b', status: 'pending' }];
  await saveRun(dir, { id: 'run-x', complete: false, startedAt: 'x', finishedAt: 'y', queue, logsByStep: { a: 'log' } });
  assert.equal(await recoverRuns(dir), 1);
  const run = await getRun(dir, 'run-x');
  assert.deepEqual(run.queue.map((s) => s.outcome), ['interrompu', 'interrompu']);
  assert.equal(run.interrupted, true);
  assert.equal(await recoverRuns(dir), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

function cleanAimEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('AIM_')) delete env[key];
  }
  return { ...env, ...extra };
}

// Le vrai run.mjs dans un dépôt jetable, avec un faux « claude » : le travail refusé doit être conservé.
test('run.mjs conserve le correctif refusé puis retire le travail du dépôt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-runner-'));
  const runnerDir = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(runnerDir, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'templates', 'run.mjs'), path.join(runnerDir, 'run.mjs'));
  fs.writeFileSync(path.join(runnerDir, 'tasks.json'), JSON.stringify([{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x' }, { id: 't2', area: 'bugs', title: 'Suite', focus: 'y' }]));
  fs.writeFileSync(path.join(runnerDir, 'config.json'), JSON.stringify({
    name: 'Essai', protected: ['^verrou$'], protectedText: 'verrou', allowedBash: [], checks: [],
  }));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  git('init', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-m', 'base');

  // Le faux moteur est un script Node préchargé qui écrit un fichier protégé au lieu de lancer « claude ».
  const fake = path.join(os.tmpdir(), `aim-fake-${process.pid}.cjs`);
  fs.writeFileSync(fake, `const cp = require('node:child_process'); const spawn = cp.spawn; const sync = cp.spawnSync;
cp.spawnSync = (c, a, o) => (c === 'claude' ? { status: 0 } : sync(c, a, o));
cp.spawn = (c, a, o) => (c === 'claude' ? spawn(process.execPath, ['-e', "require('fs').writeFileSync('verrou','x')"], { cwd: o.cwd, stdio: o.stdio }) : spawn(c, a, o));
require('node:module').syncBuiltinESMExports();`);
  const res = spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs'], { cwd: dir, encoding: 'utf8', env: cleanAimEnv() });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const patches = fs.readdirSync(path.join(dir, '.auto-improve', 'patches'));
  // Un fichier protégé est renvoyé une fois à l'auteur : deux tentatives, donc un ou deux correctifs (selon la seconde d'horodatage).
  assert.ok(patches.length === 2 || patches.length === 4, res.stdout);
  assert.match(res.stdout, /Nouvelle tentative/);
  for (const f of patches.filter((p) => p.endsWith('.patch'))) {
    assert.match(fs.readFileSync(path.join(dir, '.auto-improve', 'patches', f), 'utf8'), /verrou/);
  }
  assert.ok(!fs.existsSync(path.join(dir, 'verrou')));

  // Un premier échec garde la tâche, le deuxième d'affilée passe à la suivante.
  const next = () => JSON.parse(fs.readFileSync(path.join(dir, '.auto-improve', 'state.json'), 'utf8')).next;
  assert.equal(next(), 0);
  spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs'], { cwd: dir, encoding: 'utf8', env: cleanAimEnv() });
  assert.equal(next(), 1);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fake, { force: true });
});

test('run.mjs transmet le rejet au moteur et fait relire une seule nouvelle tentative', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-relecture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runnerDir = path.join(dir, 'scripts', 'auto-improve');
  fs.mkdirSync(runnerDir, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'templates', 'run.mjs'), path.join(runnerDir, 'run.mjs'));
  fs.writeFileSync(path.join(runnerDir, 'tasks.json'), JSON.stringify([{ id: 't1', area: 'bugs', title: 'Essai', focus: 'x' }]));
  fs.writeFileSync(path.join(runnerDir, 'config.json'), JSON.stringify({ name: 'Essai', protected: [], allowedBash: [], checks: [] }));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
  fs.writeFileSync(path.join(dir, 'exemple.txt'), 'base\n');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Essai', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base');

  const fake = path.join(dir, '.auto-improve', 'moteurs.cjs');
  fs.mkdirSync(path.dirname(fake));
  fs.writeFileSync(fake, `const cp = require('node:child_process');
const { spawn, spawnSync } = cp;
cp.spawnSync = (cmd, args, opts) => cmd === 'claude' ? { status: 0 } : spawnSync(cmd, args, opts);
cp.spawn = (cmd, args, opts) => {
  if (cmd === 'claude') return spawn(process.execPath, ['-e', ${JSON.stringify(String.raw`
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    const nouvelleTentative = prompt.includes('Écrire deuxième version.');
    const attenduSurPlace = process.env.AIM_KEEP_WORKTREE_ON_RETRY === '0' ? 'base' : 'première version';
    if (nouvelleTentative && (!prompt.includes('+première version') || fs.readFileSync('exemple.txt', 'utf8').trimEnd() !== attenduSurPlace)) process.exit(2);
    const texte = nouvelleTentative ? 'deuxième version' : 'première version';
    fs.writeFileSync('exemple.txt', texte + '\n');
    console.log(texte);
  `)}], opts);
  if (/^agy(?:\\.exe)?$/.test(require('node:path').basename(cmd))) return spawn(process.execPath, ['-e', ${JSON.stringify(String.raw`
    const fs = require('node:fs');
    const texte = fs.readFileSync('exemple.txt', 'utf8');
    const conseil = texte.includes('première') ? 'Écrire deuxième version.' : 'Deuxième rejet.';
    console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'VERDICT: REJET\n' + conseil + '\n' } }));
  `)}], opts);
  return spawn(cmd, args, opts);
};
require('node:module').syncBuiltinESMExports();`);
  const res = spawnSync(process.execPath, ['--require', fake, 'scripts/auto-improve/run.mjs', '--review', 'agy'], { cwd: dir, encoding: 'utf8', timeout: 15_000, env: cleanAimEnv() });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.equal(res.stdout.match(/VERDICT: REJET/g)?.length, 2, res.stdout);
  assert.match(res.stdout, /première version[\s\S]*Écrire deuxième version\.[\s\S]*deuxième version\r?\n[\s\S]*Deuxième rejet\./);
  const logs = path.join(dir, '.auto-improve', 'logs');
  assert.match(fs.readFileSync(path.join(logs, fs.readdirSync(logs)[0]), 'utf8'), /Écrire deuxième version\.[\s\S]*Deuxième rejet\./);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1');
  assert.equal(fs.readFileSync(path.join(dir, 'exemple.txt'), 'utf8').trimEnd(), 'base');

  // Avec AIM_KEEP_WORKTREE_ON_RETRY=0, l'arbre est réinitialisé avant la nouvelle tentative.
  const resReset = spawnSync(
    process.execPath,
    ['--require', fake, 'scripts/auto-improve/run.mjs', '--review', 'agy'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000, env: cleanAimEnv({ AIM_KEEP_WORKTREE_ON_RETRY: '0' }) },
  );
  assert.equal(resReset.status, 1, resReset.stdout + resReset.stderr);
  assert.equal(git('status', '--porcelain'), '');
});

test('déploiement : le numéro de version suit dans package-lock.json et le changelog', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-bump-'));
  const write = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
  const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  write('package.json', { name: 'x', version: '0.1.0' });
  write('package-lock.json', { name: 'x', version: '0.0.9', packages: { '': { version: '0.0.9' }, 'node_modules/y': { version: '3.0.0' } } });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.deepEqual(await bumpVersion(dir, '0.2.0'), ['package.json'], 'verrou non suivi : laissé tel quel');

  execFileSync('git', ['add', '-A'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'public'));
  write('public/changelog.json', [{ version: null, changes: ['a'] }]);
  fs.writeFileSync(path.join(dir, 'scripts', 'changelog.mjs'), `import fs from 'node:fs';
const data = JSON.parse(fs.readFileSync('public/changelog.json', 'utf8'));
data[0].version = process.argv[3];
fs.writeFileSync('public/changelog.json', JSON.stringify(data));`);
  assert.deepEqual(await bumpVersion(dir, '0.3.0'), ['package.json', 'package-lock.json', 'public/changelog.json']);
  const lock = read('package-lock.json');
  assert.deepEqual([lock.version, lock.packages[''].version, lock.packages['node_modules/y'].version], ['0.3.0', '0.3.0', '3.0.0']);
  assert.equal(read('public/changelog.json')[0].version, '0.3.0');
  assert.deepEqual(await bumpVersion(dir, '0.3.1'), ['package.json', 'package-lock.json'], 'rien en attente');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('taskYield agrège les passages récents et les entrées sans décompte de jetons', () => {
  assert.deepEqual(taskYield([]), { runs: 0, commits: 0, tokens: 0 });
  assert.deepEqual(taskYield([
    { outcome: 'commit' },
    { outcome: 'échec', tokens: 21 },
    { outcome: 'commit', tokens: 34 },
  ]), { runs: 3, commits: 2, tokens: 55 });
});

test('parseGithubStatusResults conserve les PR si la liste des issues échoue', () => {
  const pr = { number: 2, title: 'Correction' };
  assert.deepEqual(parseGithubStatusResults(
    { status: 1, stderr: '', stdout: '  Dépôt inaccessible\r\n' },
    { status: 0, stdout: JSON.stringify([pr]) },
  ), { issues: [], prs: [pr], ghError: 'Dépôt inaccessible' });
});

test('fetchWithRetry remonte le dernier statut HTTP et signale seulement les tentatives relancées', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }));
  request.mock.mockImplementationOnce(async () => ({ ok: false, status: 503 }));
  const retries = [];

  await assert.rejects(fetchWithRetry('https://example.test/archive.tar.gz', {
    retries: 2,
    delayMs: 0,
    onRetry: (attempt, error) => retries.push([attempt, error.message]),
  }), { message: 'HTTP 404' });
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(retries, [[1, 'HTTP 503']]);
});

test('les commandes d’arrêt et d’annulation transmettent le résultat du système', (t) => {
  const commande = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  syncBuiltinESMExports();
  try {
    assert.deepEqual(schedulePcShutdown(), { ok: true, error: null });
    assert.deepEqual(cancelPcShutdown(), { ok: true, error: null });
    const windows = process.platform === 'win32';
    const [programme, args] = commande.mock.calls[0].arguments;
    assert.equal(programme, 'shutdown');
    assert.deepEqual(windows ? args.slice(0, 4) : args, windows ? ['/s', '/t', '15', '/c'] : ['-h', '+1']);
    assert.deepEqual(commande.mock.calls[1].arguments.slice(0, 2), ['shutdown', [windows ? '/a' : '-c']]);

    commande.mock.mockImplementationOnce(() => ({ status: null, error: new Error('Commande indisponible') }));
    assert.deepEqual(schedulePcShutdown(), { ok: false, error: 'Commande indisponible' });
    commande.mock.mockImplementationOnce(() => ({ status: 1, stderr: '  Aucun arrêt prévu\r\n' }));
    assert.deepEqual(cancelPcShutdown(), { ok: false, error: 'Aucun arrêt prévu' });
  } finally {
    commande.mock.restore();
    syncBuiltinESMExports();
  }
});

test('spawnStreaming ne coupe pas un caractère UTF-8 entre deux chunks', async () => {
  const code = "const b=Buffer.from('é','utf8');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),150)";
  const chunks = [];
  await spawnStreaming(process.execPath, ['-e', code], process.cwd(), { onData: (c) => chunks.push(c) });
  // Les consommateurs décodent chaque chunk avec toString('utf8') : le texte doit rester intact.
  assert.equal(chunks.map((c) => c.toString('utf8')).join(''), 'é');
});

test('spawnStreaming journalise une erreur stdin et renvoie 1 si l’enfant sort avec 0, sinon conserve son code', async () => {
  const bigPrompt = 'x'.repeat(4 * 1024 * 1024);
  const okChunks = [];
  const code0 = await spawnStreaming(process.execPath, ['-e', 'process.exit(0)'], process.cwd(), {
    stdinText: bigPrompt,
    onData: (c) => okChunks.push(c),
  });
  assert.equal(code0, 1);
  assert.match(okChunks.join(''), /Erreur d’écriture sur stdin/);

  const errChunks = [];
  const code2 = await spawnStreaming(process.execPath, ['-e', 'process.exit(2)'], process.cwd(), {
    stdinText: bigPrompt,
    onData: (c) => errChunks.push(c),
  });
  assert.equal(code2, 2);
  assert.match(errChunks.join(''), /Erreur d’écriture sur stdin/);
});

test('extractCodexTokenEntries ignore les événements sans jetons et accepte un décompte partiel', () => {
  assert.deepEqual(extractCodexTokenEntries({}), []);
  assert.deepEqual(extractCodexTokenEntries({ usage: { input_tokens: 0, output_tokens: 0 } }), []);
  assert.deepEqual(extractCodexTokenEntries({ usage: { output_tokens: 12 } }, 'gpt-x:low'), [{
    provider: 'codex',
    model: 'gpt-x:low',
    inputTokens: 0,
    outputTokens: 12,
    thinkingTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 12,
    costUsd: 0,
  }]);
});

test('createStreamJsonPrinter ignore les valeurs JSON nulles ou non-objets et traite les événements suivants', () => {
  const cases = [
    {
      provider: 'codex',
      model: 'gpt-x:low',
      validLine: '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n',
      expected: ['ok\n'],
    },
    {
      provider: 'agy',
      model: 'gemini-4',
      validLine: '{"event":"step_update","step_update":{"text_delta":"ok"}}\n',
      expected: ['ok'],
    },
    {
      provider: 'claude',
      model: 'sonnet',
      validLine: '{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}\n',
      expected: ['ok\n'],
    },
  ];

  for (const { provider, model, validLine, expected } of cases) {
    const out = [];
    const printer = createStreamJsonPrinter({
      provider,
      model,
      onText: (t) => out.push(t),
    });
    printer.push('null\n42\n"texte"\n[]\n');
    printer.push(validLine);
    printer.flush();
    assert.deepEqual(out, expected);
  }
});

test('IA conseillée : le plus de tokens pour le temps restant', async () => {
  await import('../public/recommend.js');
  const now = Date.parse('2026-12-14T12:00:00Z');
  const win = (usedPercent, inMs, periodMs) => ({ usedPercent, periodMs, resetsAt: new Date(now + inMs).toISOString() });
  const five = (used, hours) => win(used, hours * 3600_000, 5 * 3600_000);
  const seven = (used, days) => win(used, days * 86400_000, 7 * 86400_000);
  const pick = (a, b) => globalThis.recommendEngine([{ key: 'claude', windows: a }, { key: 'codex', windows: b }], now);
  assert.equal(pick([five(10, 4), seven(40, 1)], [five(10, 4), seven(40, 6)]).key, 'claude', 'le temps presse');
  assert.equal(pick([five(10, 2), seven(10, 3)], [five(10, 2), seven(70, 3)]).key, 'claude', 'à délai égal, le plus de tokens');
  assert.equal(pick([five(10, 0.2), seven(50, 6)], [five(90, 4), seven(20, 6)]).key, 'codex', 'la fenêtre de 5 h ne classe pas');
  assert.equal(pick([five(100, 1), seven(10, 1)], [five(80, 4), seven(80, 6)]).key, 'codex', 'bloqué sur 5 h : écarté');
  assert.equal(pick([five(0, 1), seven(100, 3)], [null, null]), null);

  const day = 86400_000;
  assert.equal(globalThis.paceRatio(60, 1.4 * day, 7 * day).toFixed(2), '3.00', '60 % de tokens pour 20 % de temps');
  assert.equal(globalThis.paceRatio(80, null, 7 * day), 0.8, 'fenêtre non entamée : le temps compte pour 100 %');
  assert.equal(globalThis.paceRatio(50, 0, 7 * day), 50, 'jamais de division par zéro');
});

test('répartition : les étapes alternent entre les modèles choisis', () => {
  const engines = [{ provider: 'claude', model: 'opus' }, { provider: 'codex', model: 'gpt' }];
  const queue = buildQueue({ projects: ['solocial'], catalogIterations: 3, runPrs: true, review: true, reviewProvider: 'codex', engines }, SAMPLE_PROJECTS);
  assert.deepEqual(queue.map((s) => s.model), ['opus', 'gpt', 'opus', 'gpt']);
  assert.equal(queue[1].args[queue[1].args.indexOf('--model') + 1], 'gpt');
  assert.notEqual(queue[1].review, 'codex', 'le relecteur ne peut pas être l’auteur');
  assert.deepEqual(queue[3].args, [], 'la revue des PR garde ses arguments vides');
  const [dry] = buildQueue({ projects: ['solocial'], specificTask: 'x', dryRun: true, engines }, SAMPLE_PROJECTS);
  assert.ok(dry.args.includes('--dry'));
});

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
