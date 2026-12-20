import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cancelPcShutdown, schedulePcShutdown } from '../lib/shutdown.mjs';

test('arrêt du PC : planification, annulation et remontée des erreurs', (t) => {
  let resultat = { status: 0 };
  const commande = t.mock.method(childProcess, 'spawnSync', () => resultat);
  try {
    syncBuiltinESMExports();
    assert.deepEqual(schedulePcShutdown(), { ok: true, error: null });
    assert.deepEqual(cancelPcShutdown(), { ok: true, error: null });

    const appels = commande.mock.calls.map(({ arguments: args }) => args);
    if (process.platform === 'win32') {
      assert.deepEqual(appels, [
        [
          'shutdown',
          ['/s', '/t', '15', '/c', 'Auto-Improve Master : processus terminé, extinction du PC dans 15 secondes.'],
          { windowsHide: true, encoding: 'utf8' },
        ],
        ['shutdown', ['/a'], { windowsHide: true, encoding: 'utf8' }],
      ]);
    } else {
      assert.deepEqual(appels, [
        ['shutdown', ['-h', '+1'], { encoding: 'utf8' }],
        ['shutdown', ['-c'], { encoding: 'utf8' }],
      ]);
    }

    for (const action of [schedulePcShutdown, cancelPcShutdown]) {
      resultat = { status: null, error: new Error('Commande introuvable') };
      assert.deepEqual(action(), { ok: false, error: 'Commande introuvable' });

      resultat = { status: 1, stderr: 'Accès refusé\r\n' };
      assert.deepEqual(action(), { ok: false, error: 'Accès refusé' });

      resultat = { status: 1, stdout: 'Aucun arrêt en cours\r\n' };
      assert.deepEqual(action(), { ok: false, error: 'Aucun arrêt en cours' });

      resultat = { status: 2 };
      assert.deepEqual(action(), { ok: false, error: 'Code 2' });
    }
  } finally {
    commande.mock.restore();
    syncBuiltinESMExports();
  }
});

test('routes /api/shutdown, /api/shutdown-cancel et blocage pendant extinction en attente', { timeout: 5000 }, async (t) => {
  const racine = fileURLToPath(new URL('../', import.meta.url));
  const projet = path.join(racine, 'public');
  const fichierProjets = path.join(racine, 'projects.json');
  const existsSync = fs.existsSync;
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'existsSync', (fichier) => {
    if (fichier === fichierProjets) return true;
    if (fichier === path.join(racine, '.env')) return false;
    return existsSync(fichier);
  });
  t.mock.method(fs, 'readFileSync', (fichier, ...args) => (fichier === fichierProjets
    ? JSON.stringify([{ id: 'test', path: projet }])
    : readFileSync(fichier, ...args)));

  let handler;
  let port = 4199;
  t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (v) => { if (v) port = v; }, close: (cb) => cb?.() };
  });

  const calls = [];
  t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    calls.push([cmd, args]);
    return { status: 0, stdout: '', stderr: '' };
  });
  syncBuiltinESMExports();

  await import(`../server.mjs?shutdownTest=${Date.now()}`);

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

  // 1. Déclenchement direct de l'extinction
  const res1 = await request('POST', '/api/shutdown', {});
  assert.equal(res1.status, 200);
  assert.equal(res1.data.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'shutdown');

  // 2. Refus 409 si déjà programmée, et blocage de /api/run et /api/wrapup
  const resDup = await request('POST', '/api/shutdown', {});
  assert.equal(resDup.status, 409);

  const resRun = await request('POST', '/api/run', { projects: ['test'] });
  assert.equal(resRun.status, 409);

  const resWrapup = await request('POST', '/api/wrapup', { projects: [{ id: 'test' }] });
  assert.equal(resWrapup.status, 409);

  // 3. SSE init restaure shutdownPending et shutdownNotice
  const sseRes = new EventEmitter();
  let recevoirInit;
  const init = new Promise((resolve) => { recevoirInit = resolve; });
  sseRes.setHeader = () => {};
  sseRes.writeHead = () => {};
  sseRes.write = (chunk) => { recevoirInit(String(chunk)); return true; };
  sseRes.end = () => {};
  const sseReq = new EventEmitter();
  sseReq.method = 'GET';
  sseReq.url = '/api/events';
  sseReq.headers = { host: `127.0.0.1:${port}` };
  handler(sseReq, sseRes);
  const initPayload = JSON.parse((await init).replace(/^event: init\ndata: /, '').trim());
  assert.equal(initPayload.shutdownPending, true);
  assert.ok(initPayload.shutdownNotice);
  sseRes.emit('close');

  // 4. Annulation via POST /api/shutdown-cancel
  const resCancel = await request('POST', '/api/shutdown-cancel', {});
  assert.equal(resCancel.status, 200);
  assert.equal(calls.length, 2);
});
