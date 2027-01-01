import assert from 'node:assert/strict';
import test from 'node:test';
import { shutdownServer, spawnDetachedServer, stopActiveChild } from '../lib/server-control.mjs';

test('stopActiveChild tue le processus actif et supprime le verrou du projet', async () => {
  const calls = [];
  let unlockedPath = null;
  await stopActiveChild(
    { pid: 4321, kill: (sig) => calls.push(['kill', sig]) },
    { projectId: 'demo', projectPath: '/repo/demo', kind: 'catalog' },
    {
      platform: 'win32',
      runSync: (cmd, args) => calls.push([cmd, args]),
      removeRunLock: async (p) => { unlockedPath = p; },
    },
  );
  assert.deepEqual(calls, [['taskkill', ['/pid', '4321', '/t', '/f']]]);
  assert.equal(unlockedPath, '/repo/demo');

  const unixCalls = [];
  await stopActiveChild(
    { pid: 99, kill: (sig) => unixCalls.push(sig) },
    { projectId: 'demo', projectPath: '/repo/demo', kind: 'deploy' },
    {
      platform: 'linux',
      removeRunLock: async () => { throw new Error('ne doit pas supprimer le verrou sur deploy'); },
    },
  );
  assert.deepEqual(unixCalls, ['SIGKILL']);
});

test('shutdownServer nettoie timers, keep-awake, clients SSE et ferme le serveur HTTP', async () => {
  const events = [];
  const saveTimer = setInterval(() => {}, 10_000);
  const pilotTimer = setInterval(() => {}, 10_000);
  const clients = new Set([
    { end: () => events.push('client1:end') },
    { end: () => { throw new Error('déjà fermé'); } },
  ]);
  const fakeServer = {
    closeAllConnections: () => events.push('server:closeAllConnections'),
    close: (cb) => {
      events.push('server:close');
      cb();
    },
  };

  await shutdownServer({
    server: fakeServer,
    clients,
    saveTimer,
    pilotTimer,
    persistRun: () => events.push('persistRun'),
    allowSleep: () => events.push('allowSleep'),
    activeChild: { pid: 123, kill: (sig) => events.push(`child:${sig}`) },
    activeStep: null,
    platform: 'linux',
  });

  assert.equal(clients.size, 0);
  assert.deepEqual(events, [
    'persistRun',
    'child:SIGKILL',
    'allowSleep',
    'client1:end',
    'server:closeAllConnections',
    'server:close',
  ]);
});

test('spawnDetachedServer lance node en arrière-plan sans rouvrir le navigateur', () => {
  const spawnCalls = [];
  let unrefCalled = false;
  const child = spawnDetachedServer({
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
    entryFile: 'C:\\app\\server.mjs',
    cwd: 'C:\\app',
    env: { PATH: 'C:\\Windows', PORT: '4100' },
    spawn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return {
        on: () => {},
        unref: () => { unrefCalled = true; },
      };
    },
  });

  assert.ok(child);
  assert.equal(unrefCalled, true);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].cmd, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(spawnCalls[0].args, ['C:\\app\\server.mjs', '--no-open']);
  assert.equal(spawnCalls[0].opts.cwd, 'C:\\app');
  assert.equal(spawnCalls[0].opts.detached, true);
  assert.equal(spawnCalls[0].opts.stdio, 'ignore');
  assert.equal(spawnCalls[0].opts.windowsHide, true);
  assert.equal(spawnCalls[0].opts.env.AIM_NO_OPEN, '1');
  assert.equal(spawnCalls[0].opts.env.PORT, '4100');
});

test('stopActiveChild tue tous les processus parallèles et supprime leurs verrous sans doublon', async () => {
  const killed = [];
  const unlocked = [];
  const child1 = { pid: 101, kill: (sig) => killed.push([101, sig]) };
  const child2 = { pid: 202, kill: (sig) => killed.push([202, sig]) };
  await stopActiveChild(
    child2,
    { projectId: 'p2', projectPath: '/repo/p2', kind: 'issues' },
    {
      platform: 'linux',
      activeChildren: [child1, child2],
      activeSteps: [
        { projectId: 'p1', projectPath: '/repo/p1', kind: 'catalog' },
        { projectId: 'p2', projectPath: '/repo/p2', kind: 'issues' },
        { projectId: 'p3', projectPath: '/repo/p3', kind: 'prs' },
      ],
      removeRunLock: async (p) => { unlocked.push(p); },
    },
  );
  assert.deepEqual(killed, [[101, 'SIGKILL'], [202, 'SIGKILL']]);
  assert.deepEqual(unlocked, ['/repo/p1', '/repo/p2']);
});

test('shutdownServer attend la sauvegarde asynchrone et arrête le battement SSE', async () => {
  const events = [];
  let heartbeatCleared = false;
  const sseHeartbeatTimer = setInterval(() => { heartbeatCleared = false; }, 10_000);
  const originalClearInterval = globalThis.clearInterval;
  let clearedCount = 0;
  globalThis.clearInterval = (id) => {
    if (id === sseHeartbeatTimer) heartbeatCleared = true;
    clearedCount += 1;
    return originalClearInterval(id);
  };
  try {
    await shutdownServer({
      sseHeartbeatTimer,
      persistRun: async () => {
        await new Promise((r) => setTimeout(r, 15));
        events.push('persistRun:done');
      },
      allowSleep: () => events.push('allowSleep'),
    });
  } finally {
    globalThis.clearInterval = originalClearInterval;
  }
  assert.equal(heartbeatCleared, true);
  assert.equal(clearedCount, 1);
  assert.deepEqual(events, ['persistRun:done', 'allowSleep']);
});

test('stopActiveChild exécute taskkill en parallèle via runAsync sous Windows', async () => {
  const calls = [];
  const sigkills = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  const children = [
    { pid: 101, kill: (sig) => sigkills.push([101, sig]) },
    { pid: 202, kill: (sig) => sigkills.push([202, sig]) },
    { pid: 303, kill: (sig) => sigkills.push([303, sig]) },
  ];

  await stopActiveChild(null, null, {
    platform: 'win32',
    activeChildren: children,
    runSync: () => { throw new Error('runSync ne doit pas être appelé quand runAsync est fourni'); },
    runAsync: async (cmd, args) => {
      calls.push([cmd, args]);
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return { status: args[1] === '202' ? 1 : 0 };
    },
  });

  assert.equal(calls.length, 3);
  assert.equal(maxConcurrent, 3);
  assert.deepEqual(calls, [
    ['taskkill', ['/pid', '101', '/t', '/f']],
    ['taskkill', ['/pid', '202', '/t', '/f']],
    ['taskkill', ['/pid', '303', '/t', '/f']],
  ]);
  assert.deepEqual(sigkills, [[202, 'SIGKILL']]);
});
