import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function createFakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.connected = false;
  child.kill = () => {};
  child.unref = () => {};
  return child;
}

test('arrêt forcé : run_end attend la fin de taskkill et la suppression de run.lock', { timeout: 10000 }, async (t) => {
  const racine = fileURLToPath(new URL('../', import.meta.url));
  const fichierProjets = path.join(racine, 'projects.json');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-force-stop-'));
  const runsDir = path.join(tmpDir, 'runs');
  const projectDir = path.join(tmpDir, 'demo-project');
  const lockDir = path.join(projectDir, '.auto-improve');
  const lockFile = path.join(lockDir, 'run.lock');
  const runnerScript = path.join(projectDir, 'scripts', 'auto-improve', 'run.mjs');
  fs.mkdirSync(runsDir, { recursive: true });
  fs.mkdirSync(lockDir, { recursive: true });
  fs.mkdirSync(path.dirname(runnerScript), { recursive: true });
  fs.writeFileSync(runnerScript, '// test\n');

  const prevEnv = {
    AIM_RUNS_DIR: process.env.AIM_RUNS_DIR,
    AIM_PILOT_FILE: process.env.AIM_PILOT_FILE,
    AIM_APP_CONFIG_FILE: process.env.AIM_APP_CONFIG_FILE,
    AIM_APP_CONFIG_HISTORY_FILE: process.env.AIM_APP_CONFIG_HISTORY_FILE,
  };
  process.env.AIM_RUNS_DIR = runsDir;
  process.env.AIM_PILOT_FILE = path.join(tmpDir, 'pilot.json');
  process.env.AIM_APP_CONFIG_FILE = path.join(tmpDir, 'app-config.json');
  process.env.AIM_APP_CONFIG_HISTORY_FILE = path.join(tmpDir, 'app-config-history.json');

  const existsSync = fs.existsSync;
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'existsSync', (fichier) => {
    if (fichier === fichierProjets) return true;
    if (fichier === path.join(racine, '.env')) return false;
    return existsSync(fichier);
  });
  t.mock.method(fs, 'readFileSync', (fichier, ...args) => {
    if (fichier === fichierProjets) return JSON.stringify([{ id: 'demo', name: 'Demo', path: projectDir }]);
    return readFileSync(fichier, ...args);
  });

  let handler;
  let port = 4198;
  t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (v) => { if (v) port = v; }, close: (cb) => cb?.() };
  });

  let runnerChild = null;
  let resolveRunnerStarted;
  const runnerStarted = new Promise((resolve) => { resolveRunnerStarted = resolve; });

  t.mock.method(childProcess, 'execFile', (cmd, args = [], optsOrCb, maybeCb) => {
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    if (cmd === 'taskkill') {
      // Le moteur meurt tout de suite, mais taskkill rend la main plus tard.
      queueMicrotask(() => {
        runnerChild?.emit('close', 1);
      });
      setTimeout(() => {
        cb?.(null, '', '');
      }, 60);
      return createFakeChild(99999);
    }
    if (cmd === 'git' && args[0] === 'rev-parse') {
      queueMicrotask(() => cb?.(null, 'main\n', ''));
      return createFakeChild(55555);
    }
    queueMicrotask(() => cb?.(null, '', ''));
    return createFakeChild(55555);
  });

  t.mock.method(childProcess, 'spawn', (cmd, args = []) => {
    if (cmd === 'node' && args.some((a) => String(a).includes('run.mjs'))) {
      fs.writeFileSync(lockFile, JSON.stringify({ pid: 98765 }));
      runnerChild = createFakeChild(98765);
      runnerChild.kill = () => {
        runnerChild.emit('close', 1);
      };
      resolveRunnerStarted();
      return runnerChild;
    }

    const otherChild = createFakeChild(55555);
    queueMicrotask(() => {
      otherChild.stdout.end();
      otherChild.stderr.end();
      otherChild.emit('close', 0);
    });
    return otherChild;
  });
  syncBuiltinESMExports();

  t.after(() => {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    syncBuiltinESMExports();
  });

  await import(`../server.mjs?forceStopLockTest=${Date.now()}`);

  const request = (method, pathname, body) => new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = pathname;
    req.headers = {
      host: `127.0.0.1:${port}`,
      origin: `http://127.0.0.1:${port}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    };
    const res = new PassThrough();
    res.setHeader = () => {};
    res.writeHead = (code) => { res.statusCode = code; };
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : null });
    });
    handler(req, res);
  });

  const sseRes = new EventEmitter();
  let lockExistsAtRunEnd = null;
  let resolveRunEnd;
  const runEndPromise = new Promise((resolve) => { resolveRunEnd = resolve; });
  sseRes.setHeader = () => {};
  sseRes.writeHead = () => {};
  sseRes.write = (chunk) => {
    const text = String(chunk);
    if (text.includes('event: run_end\n')) {
      lockExistsAtRunEnd = existsSync(lockFile);
      resolveRunEnd();
    }
    return true;
  };
  sseRes.end = () => {};
  const sseReq = new EventEmitter();
  sseReq.method = 'GET';
  sseReq.url = '/api/events';
  sseReq.headers = { host: `127.0.0.1:${port}` };
  handler(sseReq, sseRes);

  const startRes = await request('POST', '/api/run', {
    projects: ['demo'],
    provider: 'claude',
    catalogIterations: 1,
    runIssues: false,
    runPrs: false,
    dryRun: true,
    bypassPipeline: true,
  });
  assert.equal(startRes.status, 200);

  await runnerStarted;
  assert.equal(existsSync(lockFile), true, 'run.lock doit exister pendant le cycle');

  // Double appel simultané à /api/stop { force: true } pour couvrir aussi la concurrence.
  const [stopRes1, stopRes2] = await Promise.all([
    request('POST', '/api/stop', { force: true }),
    request('POST', '/api/stop', { force: true }),
  ]);
  assert.equal(stopRes1.status, 200);
  assert.equal(stopRes2.status, 200);

  await runEndPromise;
  assert.equal(lockExistsAtRunEnd, false, 'run.lock doit déjà être supprimé quand run_end est diffusé');

  const statusRes = await request('GET', '/api/status?fast=1');
  assert.equal(statusRes.status, 200);
  const demoStatus = statusRes.data.projects.find((p) => p.id === 'demo');
  assert.equal(demoStatus?.hasLock, false, 'GET /api/status ne doit plus signaler de verrou après run_end');

  sseRes.emit('close');
});
