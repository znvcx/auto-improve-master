import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CONFIG_SCHEMA } from '../lib/app-config.mjs';
import { failureReason } from '../lib/step-summary.mjs';
import {
  computeProviderQuotaDelta,
  computeStepQuotaUsage,
  formatCompactTokens,
  formatStepUsageLine,
  sumStepTokens,
} from '../lib/token-usage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Délai dépassé (${ms} ms) : ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isolateServerStorage(configValues = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-srv-data-'));
  const runsDir = path.join(dir, 'runs');
  const pilotFile = path.join(dir, 'pilot.json');
  const configFile = path.join(dir, 'app-config.json');
  const historyFile = path.join(dir, 'app-config-history.json');
  fs.mkdirSync(runsDir, { recursive: true });
  if (configValues) {
    fs.writeFileSync(configFile, JSON.stringify({ values: configValues }, null, 2), 'utf8');
  }
  const prev = {
    AIM_RUNS_DIR: process.env.AIM_RUNS_DIR,
    AIM_PILOT_FILE: process.env.AIM_PILOT_FILE,
    AIM_APP_CONFIG_FILE: process.env.AIM_APP_CONFIG_FILE,
    AIM_APP_CONFIG_HISTORY_FILE: process.env.AIM_APP_CONFIG_HISTORY_FILE,
  };
  process.env.AIM_RUNS_DIR = runsDir;
  process.env.AIM_PILOT_FILE = pilotFile;
  process.env.AIM_APP_CONFIG_FILE = configFile;
  process.env.AIM_APP_CONFIG_HISTORY_FILE = historyFile;
  return {
    dir,
    restore() {
      for (const [key, val] of Object.entries(prev)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('CONFIG_SCHEMA expose features.showStepQuotaUsage actif par défaut et non secret', () => {
  const field = CONFIG_SCHEMA.find((f) => f.key === 'features.showStepQuotaUsage');
  assert.ok(field, 'features.showStepQuotaUsage doit être déclaré dans CONFIG_SCHEMA');
  assert.equal(field.type, 'boolean');
  assert.equal(field.default, true);
  assert.equal(field.public, true);
  assert.equal(field.secret, false);
});

test('computeStepQuotaUsage calcule les deltas 5h et hebdo et gère les remises à zéro', () => {
  const before = {
    claude: {
      available: true,
      fiveHour: { usedPercent: 18, resetsAt: '2027-01-01T15:00:00.000Z' },
      sevenDay: { usedPercent: 40, resetsAt: '2027-01-05T00:00:00.000Z' },
    },
    codex: {
      available: true,
      fiveHour: { usedPercent: 10, resetsAt: '2027-01-01T16:00:00.000Z' },
      sevenDay: { usedPercent: 25, resetsAt: '2027-01-06T00:00:00.000Z' },
    },
  };
  const after = {
    claude: {
      available: true,
      fiveHour: { usedPercent: 24, resetsAt: '2027-01-01T15:00:30.000Z' },
      sevenDay: { usedPercent: 42, resetsAt: '2027-01-05T00:00:00.000Z' },
    },
    codex: {
      available: true,
      fiveHour: { usedPercent: 13, resetsAt: '2027-01-01T16:00:00.000Z' },
      sevenDay: { usedPercent: 26, resetsAt: '2027-01-06T00:00:00.000Z' },
    },
  };

  const quota = computeStepQuotaUsage(before, after, {
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    review: 'codex',
    reviewModel: 'gpt-5.4',
  });
  assert.deepEqual(quota, {
    provider: 'claude',
    fiveHourPercent: 6,
    sevenDayPercent: 2,
    review: {
      provider: 'codex',
      fiveHourPercent: 3,
      sevenDayPercent: 1,
    },
  });

  // Remise à zéro de la fenêtre 5h (> 120 s de décalage sur resetsAt)
  const resetAfter = {
    available: true,
    fiveHour: { usedPercent: 2, resetsAt: '2027-01-01T20:00:00.000Z' },
    sevenDay: { usedPercent: 42, resetsAt: '2027-01-05T00:00:00.000Z' },
  };
  assert.deepEqual(computeProviderQuotaDelta(before.claude, resetAfter, 'claude'), {
    provider: 'claude',
    fiveHourPercent: null,
    sevenDayPercent: 2,
  });

  // Baisse d'utilisation sans reset explicite -> null
  const lowerUsedAfter = {
    available: true,
    fiveHour: { usedPercent: 12, resetsAt: '2027-01-01T15:00:00.000Z' },
    sevenDay: { usedPercent: 35, resetsAt: '2027-01-05T00:00:00.000Z' },
  };
  assert.equal(computeProviderQuotaDelta(before.claude, lowerUsedAfter, 'claude'), null);

  // Moteur principal partagé omis : le moteur de relecture non partagé reste conservé
  const partialOmit = computeStepQuotaUsage(before, after, {
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    review: 'codex',
    reviewModel: 'gpt-5.4',
    omitProviders: new Set(['claude']),
  });
  assert.deepEqual(partialOmit, {
    provider: 'claude',
    fiveHourPercent: null,
    sevenDayPercent: null,
    review: {
      provider: 'codex',
      fiveHourPercent: 3,
      sevenDayPercent: 1,
    },
  });
});

test('formatStepUsageLine formate tokens, 5h, hebdo et moteur de contre-expertise', () => {
  const tokenUsage = {
    'claude-sonnet-4-6': { totalTokens: 14_250 },
    'gpt-5.4': { totalTokens: 2_300 },
  };
  assert.equal(sumStepTokens(tokenUsage), 16_550);
  assert.equal(formatCompactTokens(950), '950');
  assert.equal(formatCompactTokens(16_550), '16.6k');
  assert.equal(formatCompactTokens(1_250_000), '1.25M');

  const line = formatStepUsageLine(tokenUsage, {
    provider: 'claude',
    fiveHourPercent: 6,
    sevenDayPercent: 2,
    review: { provider: 'codex', fiveHourPercent: 3, sevenDayPercent: 1 },
  });
  assert.equal(line, '16.6k tokens · 5h : +6 % · Hebdo : +2 % · ChatGPT (5h : +3 % · Hebdo : +1 %)');
});

test('failureReason ignore la ligne Consommation en fin de journal', () => {
  const log = [
    '=== Résultat : échec ===',
    'Consommation : 12.0k tokens · 5h : +4 % · Hebdo : +1 %',
  ].join('\n');
  const reason = failureReason({ detail: '' }, log);
  assert.equal(reason, 'Échec sans détail enregistré.');
});

test('PR fix annulé pendant le relevé initial ne lance jamais runPrFix et marque la passe annulée', async (t) => {
  const tmpProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-pr-stop-'));
  const storage = isolateServerStorage();
  const project = {
    id: 'demo-pr',
    name: 'Demo PR',
    path: tmpProjectDir,
    branch: 'main',
  };
  const projectsFile = path.join(ROOT, 'projects.json');
  const credsPath = path.join(os.homedir(), '.claude', '.credentials.json');

  const spawnCalls = [];
  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args) => {
    spawnCalls.push({ cmd, args });
    const child = new PassThrough();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.end('');
      child.stderr.end('');
      child.emit('close', 0);
    });
    return child;
  });
  const fakeExecFile = t.mock.method(childProcess, 'execFile', (cmd, args, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') {
      if (cmd === 'git' && Array.isArray(args) && args[0] === 'rev-parse') {
        queueMicrotask(() => callback(null, 'main\n', ''));
      } else {
        queueMicrotask(() => callback(new Error(`mock execFile: ${cmd}`), '', ''));
      }
    }
    return { kill: () => {} };
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(ROOT, '.env')) return false;
    if (file === credsPath) return true;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === projectsFile) return JSON.stringify([project]);
    if (file === credsPath) {
      return JSON.stringify({
        claudeAiOauth: { accessToken: 'test-token', expiresAt: Date.now() + 3600_000 },
      });
    }
    return read(file, ...args);
  });

  let releaseUsageFetch;
  let markUsageFetchStarted;
  const usageFetchStarted = new Promise((resolve) => { markUsageFetchStarted = resolve; });
  const usageFetchGate = new Promise((resolve) => { releaseUsageFetch = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const target = String(input);
    if (target.includes('api.anthropic.com/api/oauth/usage')) {
      markUsageFetchStarted();
      await usageFetchGate;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          five_hour: { utilization: 10, resets_at: new Date(Date.now() + 3600_000).toISOString() },
          seven_day: { utilization: 20, resets_at: new Date(Date.now() + 86400_000).toISOString() },
        }),
      };
    }
    throw new Error(`Unexpected fetch in test: ${target}`);
  };

  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();

  try {
    await import(`../server.mjs?prStopDuringUsage=${Date.now()}`);
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, {
        method,
        url,
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          ...(data ? { 'content-type': 'application/json' } : {}),
        },
      });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, raw, body: raw.startsWith('{') ? JSON.parse(raw) : null });
      });
      res.setHeader = () => {};
      handler(req, res);
    });

    const readSseInit = () => new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, {
        method: 'GET',
        url: '/api/events',
        headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
      });
      const res = new PassThrough();
      res.writeHead = () => {};
      res.setHeader = () => {};
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const match = buf.match(/event: init\ndata: ([^\n]+)\n/);
        if (match) {
          req.emit('close');
          res.destroy();
          resolve(JSON.parse(match[1]));
        }
      });
      handler(req, res);
    });

    const startRes = await request('POST', '/api/run', {
      projects: [project.id],
      provider: 'claude',
      fixPr: 42,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body?.ok, true);

    await withTimeout(usageFetchStarted, 5000, 'démarrage du relevé initial');

    const stopRes = await request('POST', '/api/stop', { force: true });
    assert.equal(stopRes.status, 200);

    releaseUsageFetch();

    let stopped = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running) {
        stopped = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(stopped, true, 'le cycle doit se terminer après arrêt forcé');

    const ghCalls = spawnCalls.filter((c) => c.cmd === 'gh');
    assert.equal(ghCalls.length, 0, 'runPrFix ne doit jamais être appelé après arrêt forcé pendant le relevé initial');

    const init = await withTimeout(readSseInit(), 5000, 'lecture SSE init');
    assert.equal(init.queue.length, 1);
    assert.equal(init.queue[0].status, 'skipped');
    assert.equal(init.queue[0].outcome, 'annulé');
  } finally {
    releaseUsageFetch?.();
    globalThis.fetch = originalFetch;
    fakeSpawn.mock.restore();
    fakeExecFile.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
    storage.restore();
    fs.rmSync(tmpProjectDir, { recursive: true, force: true });
  }
});

test('deux passes Claude en parallèle conservent leurs tokens et omettent les pourcentages du quota partagé', async (t) => {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-par-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-par-b-'));
  const storage = isolateServerStorage({ 'behavior.engineConcurrency': 2 });

  for (const dir of [tmpDirA, tmpDirB]) {
    fs.mkdirSync(path.join(dir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'scripts', 'auto-improve', 'run.mjs'),
      '// AIM_RUNNER_V2 AIM_BRANCH AIM_DIRECT_ISSUE_PROMPT passer-etape cureAudit handleCodexEvent\n',
    );
  }

  const projects = [
    { id: 'proj-a', name: 'Projet A', path: tmpDirA, branch: 'main' },
    { id: 'proj-b', name: 'Projet B', path: tmpDirB, branch: 'main' },
  ];
  const projectsFile = path.join(ROOT, 'projects.json');
  const credsPath = path.join(os.homedir(), '.claude', '.credentials.json');

  let releaseA;
  let releaseB;
  let markBothSpawned;
  const spawnedProjects = new Set();
  const bothSpawned = new Promise((resolve) => { markBothSpawned = resolve; });

  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args, opts) => {
    const child = new PassThrough();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 10000 + spawnedProjects.size;
    child.kill = () => {};

    if (cmd === 'node') {
      const cwd = opts?.cwd;
      const isA = cwd === tmpDirA;
      spawnedProjects.add(cwd);
      if (spawnedProjects.size === 2) markBothSpawned();

      const gate = new Promise((resolve) => {
        if (isA) releaseA = resolve;
        else releaseB = resolve;
      });
      gate.then(() => {
        const tokens = isA ? 1200 : 2500;
        child.stdout.end(
          `__AIM_USAGE__ ${JSON.stringify({ entries: [{ provider: 'claude', model: 'claude-sonnet-4-6', totalTokens: tokens }] })}\n`
          + '=== Résultat : succès ===\n',
        );
        child.stderr.end('');
        queueMicrotask(() => child.emit('close', 0));
      });
    } else {
      queueMicrotask(() => {
        child.stdout.end('');
        child.stderr.end('');
        child.emit('close', 0);
      });
    }
    return child;
  });

  const fakeExecFile = t.mock.method(childProcess, 'execFile', (cmd, args, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') {
      if (cmd === 'git' && Array.isArray(args) && args[0] === 'rev-parse') {
        queueMicrotask(() => callback(null, 'main\n', ''));
      } else {
        queueMicrotask(() => callback(new Error(`mock execFile: ${cmd}`), '', ''));
      }
    }
    return { kill: () => {} };
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(ROOT, '.env')) return false;
    if (file === credsPath) return true;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === projectsFile) return JSON.stringify(projects);
    if (file === credsPath) {
      return JSON.stringify({
        claudeAiOauth: { accessToken: 'test-token', expiresAt: Date.now() + 3600_000 },
      });
    }
    return read(file, ...args);
  });

  let aReleased = false;
  let bReleased = false;
  let markAfterAFetched;
  const afterAFetched = new Promise((resolve) => { markAfterAFetched = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const target = String(input);
    if (target.includes('api.anthropic.com/api/oauth/usage')) {
      // Avant la fin de A : relevés initiaux (10 % / 20 %).
      // Après la fin de A et avant celle de B : relevé final de A (11 % / 21 %).
      // Après la fin de B : relevé final de B (13 % / 23 %).
      let five = 10;
      let seven = 20;
      if (aReleased && !bReleased) {
        five = 11;
        seven = 21;
        queueMicrotask(markAfterAFetched);
      } else if (bReleased) {
        five = 13;
        seven = 23;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          five_hour: { utilization: five, resets_at: '2027-01-01T20:00:00.000Z' },
          seven_day: { utilization: seven, resets_at: '2027-01-05T00:00:00.000Z' },
        }),
      };
    }
    throw new Error(`Unexpected fetch in test: ${target}`);
  };

  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();

  try {
    await import(`../server.mjs?parallelQuotaOverlap=${Date.now()}`);
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, {
        method,
        url,
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          ...(data ? { 'content-type': 'application/json' } : {}),
        },
      });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, raw, body: raw.startsWith('{') ? JSON.parse(raw) : null });
      });
      res.setHeader = () => {};
      handler(req, res);
    });

    const readSseInit = () => new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, {
        method: 'GET',
        url: '/api/events',
        headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
      });
      const res = new PassThrough();
      res.writeHead = () => {};
      res.setHeader = () => {};
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const match = buf.match(/event: init\ndata: ([^\n]+)\n/);
        if (match) {
          req.emit('close');
          res.destroy();
          resolve(JSON.parse(match[1]));
        }
      });
      handler(req, res);
    });

    const startRes = await request('POST', '/api/run', {
      projects: ['proj-a', 'proj-b'],
      provider: 'claude',
      runIssues: true,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body?.ok, true);

    await withTimeout(bothSpawned, 5000, 'démarrage parallèle des deux passes');
    aReleased = true;
    releaseA();
    await withTimeout(afterAFetched, 5000, 'relevé final de la passe A');
    bReleased = true;
    releaseB();

    let finished = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running) {
        finished = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finished, true, 'le cycle parallèle doit se terminer');

    const init = await withTimeout(readSseInit(), 5000, 'lecture SSE init');
    assert.equal(init.queue.length, 2);
    const stepA = init.queue.find((s) => s.projectId === 'proj-a');
    const stepB = init.queue.find((s) => s.projectId === 'proj-b');
    assert.ok(stepA && stepB);
    assert.equal(stepA.tokenUsage['claude:claude-sonnet-4-6']?.totalTokens, 1200);
    assert.equal(stepB.tokenUsage['claude:claude-sonnet-4-6']?.totalTokens, 2500);
    assert.equal(stepA.quotaUsage ?? null, null, 'le quota partagé de la passe A doit être omis');
    assert.equal(stepB.quotaUsage ?? null, null, 'le quota partagé de la passe B doit être omis');
    assert.match(init.logsByStep[stepA.id] || '', /Consommation : 1\.2k tokens$/m);
    assert.match(init.logsByStep[stepB.id] || '', /Consommation : 2\.5k tokens$/m);
  } finally {
    releaseA?.();
    releaseB?.();
    globalThis.fetch = originalFetch;
    fakeSpawn.mock.restore();
    fakeExecFile.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
    storage.restore();
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  }
});

test('le relevé initial force une lecture fraîche pour ne pas imputer une consommation antérieure', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-fresh-before-'));
  const storage = isolateServerStorage();
  fs.mkdirSync(path.join(tmpDir, 'scripts', 'auto-improve'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'scripts', 'auto-improve', 'run.mjs'),
    '// AIM_RUNNER_V2 AIM_BRANCH AIM_DIRECT_ISSUE_PROMPT passer-etape cureAudit handleCodexEvent\n',
  );

  const projects = [{ id: 'proj-fresh', name: 'Projet Frais', path: tmpDir, branch: 'main' }];
  const projectsFile = path.join(ROOT, 'projects.json');
  const credsPath = path.join(os.homedir(), '.claude', '.credentials.json');

  let runnerFinished = false;
  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd) => {
    const child = new PassThrough();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 12345;
    child.kill = () => {};
    if (cmd === 'node') {
      queueMicrotask(() => {
        runnerFinished = true;
        child.stdout.end(
          `__AIM_USAGE__ ${JSON.stringify({ entries: [{ provider: 'claude', model: 'claude-sonnet-4-6', totalTokens: 1500 }] })}\n`
          + '=== Résultat : succès ===\n',
        );
        child.stderr.end('');
        child.emit('close', 0);
      });
    } else {
      queueMicrotask(() => {
        child.stdout.end('');
        child.stderr.end('');
        child.emit('close', 0);
      });
    }
    return child;
  });

  const fakeExecFile = t.mock.method(childProcess, 'execFile', (cmd, args, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') {
      if (cmd === 'git' && Array.isArray(args) && args[0] === 'rev-parse') {
        queueMicrotask(() => callback(null, 'main\n', ''));
      } else {
        queueMicrotask(() => callback(new Error(`mock execFile: ${cmd}`), '', ''));
      }
    }
    return { kill: () => {} };
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(ROOT, '.env')) return false;
    if (file === credsPath) return true;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === projectsFile) return JSON.stringify(projects);
    if (file === credsPath) {
      return JSON.stringify({
        claudeAiOauth: { accessToken: 'test-token', expiresAt: Date.now() + 3600_000 },
      });
    }
    return read(file, ...args);
  });

  let fetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const target = String(input);
    if (target.includes('api.anthropic.com/api/oauth/usage')) {
      fetchCount += 1;
      // 1er appel (amorçage du cache) : 10 % / 20 %.
      // 2e appel (relevé initial de la passe après une autre session) : 11 % / 21 %.
      // 3e appel (relevé final après la passe) : 13 % / 23 % (+2 points sur chaque fenêtre).
      const five = fetchCount === 1 ? 10 : (runnerFinished ? 13 : 11);
      const seven = fetchCount === 1 ? 20 : (runnerFinished ? 23 : 21);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          five_hour: { utilization: five, resets_at: '2027-01-01T20:00:00.000Z' },
          seven_day: { utilization: seven, resets_at: '2027-01-05T00:00:00.000Z' },
        }),
      };
    }
    throw new Error(`Unexpected fetch in test: ${target}`);
  };

  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();

  try {
    await import(`../server.mjs?freshBeforeUsage=${Date.now()}`);
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, {
        method,
        url,
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          ...(data ? { 'content-type': 'application/json' } : {}),
        },
      });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, raw, body: raw.startsWith('{') ? JSON.parse(raw) : null });
      });
      res.setHeader = () => {};
      handler(req, res);
    });

    const readSseInit = () => new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, {
        method: 'GET',
        url: '/api/events',
        headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
      });
      const res = new PassThrough();
      res.writeHead = () => {};
      res.setHeader = () => {};
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const match = buf.match(/event: init\ndata: ([^\n]+)\n/);
        if (match) {
          req.emit('close');
          res.destroy();
          resolve(JSON.parse(match[1]));
        }
      });
      handler(req, res);
    });

    // Amorce le cache Claude à 10 % / 20 %.
    const primeRes = await request('GET', '/api/claude-usage?force=1');
    assert.equal(primeRes.status, 200);
    assert.equal(primeRes.body?.fiveHour?.usedPercent, 10);

    const startRes = await request('POST', '/api/run', {
      projects: ['proj-fresh'],
      provider: 'claude',
      runIssues: true,
    });
    assert.equal(startRes.status, 200);

    let finished = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running) {
        finished = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finished, true, 'la passe doit se terminer');

    const init = await withTimeout(readSseInit(), 5000, 'lecture SSE init');
    assert.equal(init.queue.length, 1);
    const step = init.queue[0];
    assert.deepEqual(step.quotaUsage, {
      provider: 'claude',
      fiveHourPercent: 2,
      sevenDayPercent: 2,
    });
    assert.match(init.logsByStep[step.id] || '', /Consommation : 1\.5k tokens · 5h : \+2 % · Hebdo : \+2 %$/m);
  } finally {
    globalThis.fetch = originalFetch;
    fakeSpawn.mock.restore();
    fakeExecFile.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
    storage.restore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('activer le suivi pendant une passe Claude sans suivi empêche la passe suivante de s’attribuer les deux', async (t) => {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-toggle-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-toggle-b-'));
  const storage = isolateServerStorage({
    'behavior.engineConcurrency': 2,
    'features.showStepQuotaUsage': false,
  });

  for (const dir of [tmpDirA, tmpDirB]) {
    fs.mkdirSync(path.join(dir, 'scripts', 'auto-improve'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'scripts', 'auto-improve', 'run.mjs'),
      '// AIM_RUNNER_V2 AIM_BRANCH AIM_DIRECT_ISSUE_PROMPT passer-etape cureAudit handleCodexEvent\n',
    );
  }

  const projects = [
    { id: 'proj-a', name: 'Projet A', path: tmpDirA, branch: 'main' },
    { id: 'proj-b', name: 'Projet B', path: tmpDirB, branch: 'main' },
  ];
  const projectsFile = path.join(ROOT, 'projects.json');
  const credsPath = path.join(os.homedir(), '.claude', '.credentials.json');

  let releaseA;
  let releaseB1;
  let releaseB2;
  let markFirstPairSpawned;
  let markB2Spawned;
  let aSpawnCount = 0;
  let bSpawnCount = 0;
  const firstPairSpawned = new Promise((resolve) => { markFirstPairSpawned = resolve; });
  const b2Spawned = new Promise((resolve) => { markB2Spawned = resolve; });

  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args, opts) => {
    const child = new PassThrough();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 20000 + bSpawnCount + aSpawnCount;
    child.kill = () => {};

    if (cmd === 'node') {
      const cwd = opts?.cwd;
      const isA = cwd === tmpDirA;
      let gate;
      let tokens;
      if (isA) {
        aSpawnCount += 1;
        const idx = aSpawnCount;
        tokens = 1200;
        gate = idx === 1 ? new Promise((resolve) => { releaseA = resolve; }) : Promise.resolve();
      } else {
        bSpawnCount += 1;
        const idx = bSpawnCount;
        tokens = idx === 1 ? 800 : 2500;
        gate = new Promise((resolve) => {
          if (idx === 1) releaseB1 = resolve;
          else releaseB2 = resolve;
        });
        if (idx === 2) markB2Spawned();
      }
      if (aSpawnCount >= 1 && bSpawnCount >= 1) markFirstPairSpawned();

      gate.then(() => {
        child.stdout.end(
          `__AIM_USAGE__ ${JSON.stringify({ entries: [{ provider: 'claude', model: 'claude-sonnet-4-6', totalTokens: tokens }] })}\n`
          + '=== Résultat : succès ===\n',
        );
        child.stderr.end('');
        queueMicrotask(() => child.emit('close', 0));
      });
    } else {
      queueMicrotask(() => {
        child.stdout.end('');
        child.stderr.end('');
        child.emit('close', 0);
      });
    }
    return child;
  });

  const fakeExecFile = t.mock.method(childProcess, 'execFile', (cmd, args, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') {
      if (cmd === 'git' && Array.isArray(args) && args[0] === 'rev-parse') {
        queueMicrotask(() => callback(null, 'main\n', ''));
      } else {
        queueMicrotask(() => callback(new Error(`mock execFile: ${cmd}`), '', ''));
      }
    }
    return { kill: () => {} };
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(ROOT, '.env')) return false;
    if (file === credsPath) return true;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === projectsFile) return JSON.stringify(projects);
    if (file === credsPath) {
      return JSON.stringify({
        claudeAiOauth: { accessToken: 'test-token', expiresAt: Date.now() + 3600_000 },
      });
    }
    return read(file, ...args);
  });

  let b2Finished = false;
  let markB2Fetched;
  const b2Fetched = new Promise((resolve) => { markB2Fetched = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const target = String(input);
    if (target.includes('api.anthropic.com/api/oauth/usage')) {
      let five = 10;
      let seven = 20;
      if (b2Finished) {
        five = 14;
        seven = 24;
        queueMicrotask(markB2Fetched);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          five_hour: { utilization: five, resets_at: '2027-01-01T20:00:00.000Z' },
          seven_day: { utilization: seven, resets_at: '2027-01-05T00:00:00.000Z' },
        }),
      };
    }
    throw new Error(`Unexpected fetch in test: ${target}`);
  };

  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();

  try {
    await import(`../server.mjs?toggleQuotaOverlap=${Date.now()}`);
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, {
        method,
        url,
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          ...(data ? { 'content-type': 'application/json' } : {}),
        },
      });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, raw, body: raw.startsWith('{') ? JSON.parse(raw) : null });
      });
      res.setHeader = () => {};
      handler(req, res);
    });

    const readSseInit = () => new Promise((resolve) => {
      const req = Readable.from([]);
      Object.assign(req, {
        method: 'GET',
        url: '/api/events',
        headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
      });
      const res = new PassThrough();
      res.writeHead = () => {};
      res.setHeader = () => {};
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const match = buf.match(/event: init\ndata: ([^\n]+)\n/);
        if (match) {
          req.emit('close');
          res.destroy();
          resolve(JSON.parse(match[1]));
        }
      });
      handler(req, res);
    });

    const startRes = await request('POST', '/api/run', {
      projects: ['proj-a', 'proj-b'],
      provider: 'claude',
      catalogIterations: 1,
      runIssues: true,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body?.ok, true);

    await withTimeout(firstPairSpawned, 5000, 'démarrage des deux premières passes sans suivi');

    // Active le suivi en temps réel pendant que la passe sur proj-a tourne encore.
    const cfgRes = await request('POST', '/api/config', { 'features.showStepQuotaUsage': true });
    assert.equal(cfgRes.status, 200);

    // Termine la première passe de proj-b pour déclencher la seconde passe de proj-b avec suivi actif.
    releaseB1();
    await withTimeout(b2Spawned, 5000, 'démarrage de la seconde passe de proj-b avec suivi actif');

    // Termine la seconde passe de proj-b pendant que la passe sur proj-a (lancée sans suivi) tourne encore.
    b2Finished = true;
    releaseB2();
    await withTimeout(b2Fetched, 5000, 'relevé final de la seconde passe de proj-b');
    releaseA();

    let finished = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running) {
        finished = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finished, true, 'le cycle doit se terminer');

    const init = await withTimeout(readSseInit(), 5000, 'lecture SSE init');
    const bSteps = init.queue.filter((s) => s.projectId === 'proj-b');
    assert.equal(bSteps.length, 2);
    const secondBStep = bSteps[1];
    assert.equal(secondBStep.tokenUsage['claude:claude-sonnet-4-6']?.totalTokens, 2500);
    assert.equal(
      secondBStep.quotaUsage ?? null,
      null,
      'le quota partagé avec une passe lancée sans suivi doit être omis',
    );
    assert.match(init.logsByStep[secondBStep.id] || '', /Consommation : 2\.5k tokens$/m);
  } finally {
    releaseA?.();
    releaseB1?.();
    releaseB2?.();
    globalThis.fetch = originalFetch;
    fakeSpawn.mock.restore();
    fakeExecFile.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
    storage.restore();
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  }
});
