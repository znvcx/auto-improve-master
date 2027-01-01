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
import { deploymentStatus, deployGithubWorkflow } from '../lib/deploy.mjs';
import { planProject, runWrapupProject } from '../lib/wrapup.mjs';

// Les cycles d'essai ne vont pas dans l'historique de la personne, limité à 30.
const RUNS = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-runs-'));
process.env.AIM_RUNS_DIR = RUNS;
test.after(() => fs.rmSync(RUNS, { recursive: true, force: true }));

test('GitHub : la branche distante et le run confirmé pilotent les deux parcours de déploiement', { timeout: 60000 }, async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-'));
  const origin = path.join(dir, 'origin.git');
  const local = path.join(dir, 'local');
  const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '--bare', '--initial-branch=develop', origin);
  const treeWith = (input) => childProcess.execFileSync('git', ['mktree'], { cwd: origin, input, encoding: 'utf8' }).trim();
  const runner = git(origin, 'hash-object', '-w', path.join(root, 'templates', 'run.mjs'));
  const scripts = treeWith(`040000 tree ${treeWith(`100644 blob ${runner}\trun.mjs\n`)}\tauto-improve\n`);
  const tree = treeWith(`040000 tree ${scripts}\tscripts\n`);
  const commit = (...parents) => git(origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    'commit-tree', tree, '-m', 'Version', ...parents.flatMap((sha) => ['-p', sha]));
  const first = commit();
  git(origin, 'update-ref', 'refs/heads/develop', first);
  git(dir, 'clone', '-q', origin, local);

  const project = { id: 'demo', name: 'Démo', path: local, branch: 'develop', workflow: 'deploy.yml',
    deployType: 'github-workflow', githubRepo: 'exemple/demo' };
  const logs = [];
  const ctx = { appendLog: (_step, msg) => logs.push(msg), setActiveChild() {}, shouldStop: () => false };
  const exec = childProcess.execFile;
  const spawn = childProcess.spawn;
  let dispatches = 0;
  let runSha = first;
  let watchCode = 0;
  let ambiguous = false;
  let unreadable = false;
  let advanceOnDispatch = null;
  const launch = () => {
    dispatches += 1;
    if (advanceOnDispatch) git(origin, 'update-ref', 'refs/heads/develop', advanceOnDispatch);
    return ambiguous ? '' : `https://github.com/exemple/demo/actions/runs/${dispatches}\n`;
  };
  const runs = () => dispatches
    ? [{ databaseId: dispatches, headSha: runSha, headBranch: 'develop', conclusion: 'success',
      status: 'completed', event: 'workflow_dispatch', createdAt: new Date().toISOString() }]
    : [];
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    if (unreadable && cmd === 'git' && args[0] === 'ls-remote') return cb(null, 'réponse invalide', '');
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    const output = args[0] === 'workflow' ? launch()
      : JSON.stringify(args[0] !== 'run' ? [] : (args[1] === 'view' ? runs()[0] : runs()));
    queueMicrotask(() => cb(null, output, ''));
  });
  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args, options) => {
    const push = cmd === 'git' && args[0] === 'push';
    if (!push && cmd !== 'gh') return spawn(cmd, args, options);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      if (push) {
        const sha = git(local, 'rev-parse', 'HEAD');
        git(origin, 'update-ref', 'refs/heads/develop', sha);
        git(local, 'update-ref', 'refs/remotes/origin/develop', sha);
      }
      child.emit('close', push ? 0 : watchCode);
    });
    return child;
  });
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const projectsFile = path.join(root, 'projects.json');
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(root, '.env')) return false;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) =>
    file === projectsFile ? JSON.stringify([project]) : read(file, ...args));
  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();
  try {
    await import('../server.mjs?deployTest');
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, { method, url, headers: {
        host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
        ...(data ? { 'content-type': 'application/json' } : {}),
      } });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
      res.setHeader = () => {};
      handler(req, res);
    });
    assert.equal((await request('GET', '/api/status')).body.projects[0].deployment.code, 'first');
    assert.equal((await deployGithubWorkflow(project, 'étape', ctx)).outcome, 'déployé');
    assert.equal((await request('GET', '/api/status')).body.projects[0].deployment.code, 'first', 'réponse gardée en mémoire');
    const status = (await request('GET', '/api/status?force=1')).body.projects[0].deployment;
    assert.equal(status.eligible, false);
    process.env.AIM_ADMIN_TOKEN = 'jeton-de-test';
    try {
      assert.equal((await request('POST', '/api/deploy', { projectId: project.id })).status, 401, 'le jeton d’administration protège le déploiement');
      assert.equal((await request('POST', '/api/vitrine/save', {})).status, 401);
    } finally {
      delete process.env.AIM_ADMIN_TOKEN;
    }
    assert.equal(status.lastDeploy.sha, first);
    assert.equal((await deploymentStatus(project, { getConfig: () => false })).eligible, true);
    assert.equal((await request('POST', '/api/deploy', { projectId: project.id })).status, 409);
    assert.equal((await runWrapupProject(root, project, { deploy: true }, 'étape', ctx)).outcome, 'partiel');
    assert.match(logs.join(''), /utilise déjà ce commit/);
    assert.equal(dispatches, 1);

    const second = commit(first);
    git(origin, 'update-ref', 'refs/heads/main', second);
    assert.equal((await deploymentStatus(project)).code, 'current');
    git(local, 'fetch', '-q', 'origin', 'main');
    git(local, 'update-ref', 'refs/heads/develop', second);
    assert.equal((await deploymentStatus(project)).code, 'sync');
    assert.equal((await request('POST', '/api/deploy', { projectId: project.id })).status, 409);
    const plan = await planProject(root, project);
    assert.equal(plan.actions.find(({ id }) => id === 'deploy').recommended, true);
    runSha = second;
    assert.equal((await runWrapupProject(root, project, { deploy: true }, 'étape', ctx)).outcome, 'terminé');
    assert.equal((await deploymentStatus(project)).lastDeploy.sha, second);

    const third = commit(second);
    git(origin, 'update-ref', 'refs/heads/develop', third);
    assert.equal((await request('GET', '/api/status?force=1')).body.projects[0].deployment.eligible, true);
    runSha = third;
    watchCode = 1;
    assert.equal((await deployGithubWorkflow(project, 'étape', ctx)).outcome, 'échec');
    assert.equal((await deploymentStatus(project)).lastDeploy.sha, second);
    watchCode = 0;
    ambiguous = true;
    assert.match((await deployGithubWorkflow(project, 'étape', ctx)).detail, /Impossible de confirmer/);
    assert.equal((await deploymentStatus(project)).lastDeploy.sha, second);
    ambiguous = false;
    advanceOnDispatch = commit(third);
    runSha = advanceOnDispatch;
    assert.equal((await deployGithubWorkflow(project, 'étape', ctx)).outcome, 'déployé');
    const reloaded = await import('../lib/deploy.mjs?relance');
    assert.equal((await reloaded.deploymentStatus(project)).lastDeploy.sha, advanceOnDispatch);
    assert.equal((await reloaded.deploymentStatus(project)).eligible, false);
    assert.equal(dispatches, 5);

    unreadable = true;
    assert.equal((await deploymentStatus(project)).code, 'unknown');
    assert.equal((await request('POST', '/api/deploy', { projectId: project.id })).status, 409);
    unreadable = false;
    git(local, 'remote', 'set-url', 'origin', path.join(dir, 'absent'));
    assert.equal((await deploymentStatus(project)).code, 'unknown');
    assert.equal(dispatches, 5);
  } finally {
    fakeExec.mock.restore();
    fakeSpawn.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Déploiement groupé : exécute les projets sélectionnés l’un après l’autre et bloque les doublons', { timeout: 60000 }, async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-batch-'));
  const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeRepo = (id) => {
    const origin = path.join(dir, `${id}.git`);
    const local = path.join(dir, id);
    git(dir, 'init', '-q', '--bare', '--initial-branch=main', origin);
    const tree = childProcess.execFileSync('git', ['mktree'], {
      cwd: origin,
      input: `100644 blob ${git(origin, 'hash-object', '-w', path.join(root, 'README.md'))}\tREADME.md\n`,
      encoding: 'utf8',
    }).trim();
    const sha = git(origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit-tree', tree, '-m', 'Initial');
    git(origin, 'update-ref', 'refs/heads/main', sha);
    git(dir, 'clone', '-q', origin, local);
    return {
      project: {
        id,
        name: `Projet ${id}`,
        path: local,
        branch: 'main',
        workflow: 'deploy.yml',
        deployType: 'github-workflow',
        githubRepo: `exemple/${id}`,
      },
      sha,
    };
  };

  const a = makeRepo('alpha');
  const b = makeRepo('beta');
  const projects = [a.project, b.project];
  const byPath = new Map([[a.project.path, a], [b.project.path, b]]);
  const events = [];
  const runsByRepo = new Map();
  let nextRunId = 1;

  const exec = childProcess.execFile;
  const spawn = childProcess.spawn;
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    const cwd = typeof options === 'object' ? options.cwd : '';
    const entry = byPath.get(cwd);
    if (args[0] === 'workflow' && args[1] === 'run') {
      const id = nextRunId++;
      events.push(`start:${entry.project.id}`);
      runsByRepo.set(String(id), {
        databaseId: id,
        headSha: entry.sha,
        headBranch: 'main',
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: 'success',
        createdAt: new Date().toISOString(),
      });
      queueMicrotask(() => cb(null, `https://github.com/${entry.project.githubRepo}/actions/runs/${id}\n`, ''));
      return;
    }
    if (args[0] === 'run' && args[1] === 'view') {
      const run = runsByRepo.get(String(args[2]));
      queueMicrotask(() => cb(null, JSON.stringify(run), ''));
      return;
    }
    queueMicrotask(() => cb(null, '[]', ''));
  });

  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args, options) => {
    if (cmd !== 'gh') return spawn(cmd, args, options);
    const entry = byPath.get(options?.cwd);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    setTimeout(() => {
      events.push(`end:${entry.project.id}`);
      child.emit('close', 0);
    }, 30);
    return child;
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const projectsFile = path.join(root, 'projects.json');
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(root, '.env')) return false;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) =>
    file === projectsFile ? JSON.stringify(projects) : read(file, ...args));
  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();
  try {
    await import('../server.mjs?deployBatchTest');
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, { method, url, headers: {
        host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
        ...(data ? { 'content-type': 'application/json' } : {}),
      } });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
      res.setHeader = () => {};
      handler(req, res);
    });

    assert.equal((await request('POST', '/api/deploy-batch', { items: [] })).status, 400);
    assert.equal((await request('POST', '/api/deploy-batch', {
      items: [{ projectId: 'alpha' }, { projectId: 'alpha' }],
    })).status, 400);

    const launch = await request('POST', '/api/deploy-batch', {
      items: [{ projectId: 'alpha' }, { projectId: 'beta' }],
    });
    assert.equal(launch.status, 200);
    assert.equal(launch.body.count, 2);

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running && events.length >= 4) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.deepEqual(events, ['start:alpha', 'end:alpha', 'start:beta', 'end:beta']);
    while (!fs.readdirSync(RUNS).length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    assert.equal(fs.readdirSync(RUNS).length, 1, 'cycle enregistré dans le dossier d’essai');
    assert.equal((await deploymentStatus(a.project)).lastDeploy.sha, a.sha);
    assert.equal((await deploymentStatus(b.project)).lastDeploy.sha, b.sha);
    assert.equal((await request('POST', '/api/deploy-batch', {
      items: [{ projectId: 'alpha' }, { projectId: 'beta' }],
    })).status, 409);
  } finally {
    fakeExec.mock.restore();
    fakeSpawn.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
  }
});

test('YunoHost : /api/deploy ne change pas de branche si la version est invalide', { timeout: 60000 }, async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-ynh-branch-'));
  const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeRepo = (name, branch) => {
    const origin = path.join(dir, `${name}.git`);
    const local = path.join(dir, name);
    git(dir, 'init', '-q', '--bare', `--initial-branch=${branch}`, origin);
    const tree = childProcess.execFileSync('git', ['mktree'], {
      cwd: origin,
      input: `100644 blob ${git(origin, 'hash-object', '-w', path.join(root, 'README.md'))}\tREADME.md\n`,
      encoding: 'utf8',
    }).trim();
    const sha = git(origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit-tree', tree, '-m', 'Initial');
    git(origin, 'update-ref', `refs/heads/${branch}`, sha);
    git(dir, 'clone', '-q', origin, local);
    git(local, 'checkout', '-q', '-b', 'autre-branche');
    return local;
  };

  const appPath = makeRepo('app', 'main');
  const ynhPath = makeRepo('app_ynh', 'main');
  const project = {
    id: 'ynh-demo',
    name: 'Ynh Démo',
    path: appPath,
    branch: 'main',
    deployType: 'yunohost',
    ynhPath,
    ynhBranch: 'main',
  };

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const projectsFile = path.join(root, 'projects.json');
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile) return true;
    if (file === path.join(root, '.env')) return false;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) =>
    file === projectsFile ? JSON.stringify([project]) : read(file, ...args));
  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();
  try {
    await import('../server.mjs?deployYnhBranchTest');
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, { method, url, headers: {
        host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
        ...(data ? { 'content-type': 'application/json' } : {}),
      } });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
      res.setHeader = () => {};
      handler(req, res);
    });

    const bad = await request('POST', '/api/deploy', { projectId: project.id, version: 'invalide' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /version invalide/);
    assert.equal(git(appPath, 'rev-parse', '--abbrev-ref', 'HEAD'), 'autre-branche');
    assert.equal(git(ynhPath, 'rev-parse', '--abbrev-ref', 'HEAD'), 'autre-branche');
  } finally {
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Déploiement groupé : stopBatchDeployOnFailure interrompt les projets suivants dès un échec', { timeout: 60000 }, async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-deploy-batch-stop-'));
  const git = (cwd, ...args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeRepo = (id) => {
    const local = path.join(dir, id);
    git(dir, 'init', '-q', '--initial-branch=main', local);
    const tree = childProcess.execFileSync('git', ['mktree'], {
      cwd: local,
      input: `100644 blob ${git(local, 'hash-object', '-w', path.join(root, 'README.md'))}\tREADME.md\n`,
      encoding: 'utf8',
    }).trim();
    const sha = git(local, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit-tree', tree, '-m', 'Initial');
    git(local, 'update-ref', 'refs/heads/main', sha);
    git(local, 'checkout', '-q', '-f', 'main');
    git(local, 'remote', 'add', 'origin', `https://github.com/exemple/${id}.git`);
    return {
      project: {
        id,
        name: `Projet ${id}`,
        path: local,
        branch: 'main',
        workflow: 'deploy.yml',
        deployType: 'github-workflow',
        githubRepo: `exemple/${id}`,
      },
      sha,
    };
  };

  const a = makeRepo('alpha');
  const b = makeRepo('beta');
  const c = makeRepo('gamma');
  const projects = [a.project, b.project, c.project];
  const byPath = new Map([[a.project.path, a], [b.project.path, b], [c.project.path, c]]);
  const events = [];
  const runsByRepo = new Map();
  let nextRunId = 1;

  const exec = childProcess.execFile;
  const spawn = childProcess.spawn;
  const fakeExec = t.mock.method(childProcess, 'execFile', (cmd, args, options, cb) => {
    const cwd = typeof options === 'object' ? options.cwd : '';
    const entry = byPath.get(cwd);
    if (cmd === 'git' && args[0] === 'ls-remote' && entry) {
      queueMicrotask(() => cb(null, `${entry.sha}\trefs/heads/main\n`, ''));
      return;
    }
    if (cmd !== 'gh') return exec(cmd, args, options, cb);
    if (args[0] === 'workflow' && args[1] === 'run') {
      const id = nextRunId++;
      events.push(`start:${entry.project.id}`);
      runsByRepo.set(String(id), {
        databaseId: id,
        headSha: entry.sha,
        headBranch: 'main',
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: entry.project.id === 'beta' ? 'failure' : 'success',
        createdAt: new Date().toISOString(),
      });
      queueMicrotask(() => cb(null, `https://github.com/${entry.project.githubRepo}/actions/runs/${id}\n`, ''));
      return;
    }
    if (args[0] === 'run' && args[1] === 'view') {
      const run = runsByRepo.get(String(args[2]));
      queueMicrotask(() => cb(null, JSON.stringify(run), ''));
      return;
    }
    queueMicrotask(() => cb(null, '[]', ''));
  });

  const fakeSpawn = t.mock.method(childProcess, 'spawn', (cmd, args, options) => {
    if (cmd !== 'gh') return spawn(cmd, args, options);
    const entry = byPath.get(options?.cwd);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    setTimeout(() => {
      events.push(`end:${entry.project.id}`);
      child.emit('close', entry.project.id === 'beta' ? 1 : 0);
    }, 30);
    return child;
  });

  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const projectsFile = path.join(root, 'projects.json');
  const appConfigFile = path.join(root, '.auto-improve', 'app-config.json');
  const fakeExists = t.mock.method(fs, 'existsSync', (file) => {
    if (file === projectsFile || file === appConfigFile) return true;
    if (file === path.join(root, '.env')) return false;
    return exists(file);
  });
  const fakeRead = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === projectsFile) return JSON.stringify(projects);
    if (file === appConfigFile) return JSON.stringify({ values: { 'features.stopBatchDeployOnFailure': true } });
    return read(file, ...args);
  });
  let handler;
  let port;
  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  syncBuiltinESMExports();
  try {
    await import('../server.mjs?deployBatchStopTest');
    const request = (method, url, data) => new Promise((resolve) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, { method, url, headers: {
        host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
        ...(data ? { 'content-type': 'application/json' } : {}),
      } });
      const res = new PassThrough();
      res.writeHead = (status) => { res.statusCode = status; };
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
      res.setHeader = () => {};
      handler(req, res);
    });

    const beforeRuns = new Set(fs.readdirSync(RUNS));
    const launch = await request('POST', '/api/deploy-batch', {
      items: [{ projectId: 'alpha' }, { projectId: 'beta' }, { projectId: 'gamma' }],
    });
    assert.equal(launch.status, 200);
    assert.equal(launch.body.count, 3);

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const st = await request('GET', '/api/status');
      if (!st.body.running && events.length >= 4) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.deepEqual(events, ['start:alpha', 'end:alpha', 'start:beta', 'end:beta']);
    let newRunFile;
    while (Date.now() < deadline) {
      newRunFile = fs.readdirSync(RUNS).find((f) => f.endsWith('.json') && !beforeRuns.has(f));
      if (newRunFile) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(newRunFile, 'le cycle doit être enregistré');
    const savedRun = JSON.parse(fs.readFileSync(path.join(RUNS, newRunFile), 'utf8'));
    assert.equal(savedRun.queue.length, 3);
    assert.equal(savedRun.queue[0].status, 'done');
    assert.equal(savedRun.queue[1].status, 'failed');
    assert.equal(savedRun.queue[1].outcome, 'échec');
    assert.equal(savedRun.queue[2].status, 'skipped');
    assert.equal(savedRun.queue[2].outcome, 'annulé');
    assert.match(savedRun.queue[2].detail, /Projet beta/);
  } finally {
    fakeExec.mock.restore();
    fakeSpawn.mock.restore();
    fakeExists.mock.restore();
    fakeRead.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
  }
});
