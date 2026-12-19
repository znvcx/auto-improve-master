import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { testSshConnection } from '../lib/setup.mjs';
import { handleSetupRoute } from '../lib/setup-routes.mjs';

/** Contexte factice : capture la réponse JSON au lieu d'utiliser un vrai serveur. */
function makeCtx(dir, { busy = false, body = {} } = {}) {
  const sent = [];
  const ctx = {
    toolRoot: dir,
    projectsFile: path.join(dir, 'projects.json'),
    envFile: path.join(dir, '.env'),
    envExampleFile: path.join(dir, '.env.example'),
    port: 4100,
    isBusy: () => busy,
    readJsonBody: async () => body,
    sendJson: (_res, status, payload) => sent.push({ status, payload }),
  };
  return { ctx, sent };
}

const call = (method, pathname, ctx, search = '') => handleSetupRoute(
  { method },
  { headersSent: false },
  new URL(`http://localhost${pathname}${search}`),
  ctx,
);

test('handleSetupRoute ignore les routes hors /api/setup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  try {
    const { ctx, sent } = makeCtx(dir);
    assert.equal(await call('GET', '/api/projects', ctx), false);
    assert.equal(sent.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute refuse les écritures pendant un cycle (409)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  try {
    const { ctx, sent } = makeCtx(dir, { busy: true, body: { id: 'x' } });
    assert.equal(await call('POST', '/api/setup/project/remove', ctx), true);
    assert.equal(sent[0].status, 409);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute : route POST inconnue → 404, projet absent → 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  try {
    const unknown = makeCtx(dir, { body: {} });
    assert.equal(await call('POST', '/api/setup/inconnue', unknown.ctx), true);
    assert.equal(unknown.sent[0].status, 404);

    fs.writeFileSync(path.join(dir, 'projects.json'), '[]');
    const missing = makeCtx(dir, { body: { id: 'absent' } });
    assert.equal(await call('POST', '/api/setup/project/remove', missing.ctx), true);
    assert.equal(missing.sent[0].status, 400);
    assert.match(missing.sent[0].payload.error, /introuvable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute : un chemin relatif est refusé à l’inspection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  try {
    const { ctx, sent } = makeCtx(dir, { body: { path: 'dossier/relatif' } });
    assert.equal(await call('POST', '/api/setup/inspect', ctx), true);
    assert.equal(sent[0].status, 400);
    assert.match(sent[0].payload.error, /chemin complet/);

    const empty = makeCtx(dir, { body: { path: '  ' } });
    await call('POST', '/api/setup/inspect', empty.ctx);
    assert.match(empty.sent[0].payload.error, /dossier/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute /env : réglage inconnu refusé, changement de PORT signalé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  const savedPort = process.env.PORT;
  try {
    const bad = makeCtx(dir, { body: { values: { PAS_UN_REGLAGE: '1' } } });
    await call('POST', '/api/setup/env', bad.ctx);
    assert.equal(bad.sent[0].status, 400);
    assert.equal(fs.existsSync(path.join(dir, '.env')), false);

    const same = makeCtx(dir, { body: { values: { PORT: '4100' } } });
    await call('POST', '/api/setup/env', same.ctx);
    assert.equal(same.sent[0].status, 200);
    assert.equal(same.sent[0].payload.restartNeeded, false);

    const changed = makeCtx(dir, { body: { values: { PORT: '4200' } } });
    await call('POST', '/api/setup/env', changed.ctx);
    assert.equal(changed.sent[0].payload.restartNeeded, true);
    assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /^PORT=4200$/m);
  } finally {
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute /test-ssh : refuse un hôte vide ou invalide (400)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-'));
  try {
    const empty = makeCtx(dir, { body: { host: '   ' } });
    assert.equal(await call('POST', '/api/setup/test-ssh', empty.ctx), true);
    assert.equal(empty.sent[0].status, 400);

    const invalid = makeCtx(dir, { body: { host: 'bad host; rm -rf' } });
    assert.equal(await call('POST', '/api/setup/test-ssh', invalid.ctx), true);
    assert.equal(invalid.sent[0].status, 400);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('testSshConnection : succès, diagnostic IP sans utilisateur et échec sudo', async () => {
  const okRes = await testSshConnection('yunohost', {
    runner: async (_cmd, args) => (args.includes('__AIM_SSH_OK__')
      ? { status: 0, stdout: '__AIM_SSH_OK__\n', stderr: '' }
      : { status: 0, stdout: 'yunohost 11.2.10\n', stderr: '' }),
  });
  assert.equal(okRes.ok, true);
  assert.match(okRes.message, /11\.2\.10/);

  const deniedIp = await testSshConnection('83.228.221.55', {
    runner: async () => ({ status: 255, stdout: '', stderr: 'Permission denied (publickey).' }),
  });
  assert.equal(deniedIp.ok, false);
  assert.equal(deniedIp.stage, 'ssh');
  assert.match(deniedIp.message, /utilisateur@/);

  const sudoFail = await testSshConnection('yunohost', {
    runner: async (_cmd, args) => (args.includes('__AIM_SSH_OK__')
      ? { status: 0, stdout: '__AIM_SSH_OK__\n', stderr: '' }
      : { status: 1, stdout: '', stderr: 'sudo: a password is required' }),
  });
  assert.equal(sudoFail.ok, false);
  assert.equal(sudoFail.stage, 'sudo');
  assert.match(sudoFail.hint, /sudoers|root/);
});
