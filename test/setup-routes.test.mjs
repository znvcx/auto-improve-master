import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { inferYunohostSuggestions, testSshConnection, writeEnvValues } from '../lib/setup.mjs';
import { handleSetupRoute } from '../lib/setup-routes.mjs';
import { commitPreparedFiles, prepareProjectFiles, upsertProjectEntry } from '../lib/onboard.mjs';
import { hexToHue, hslToHex, pickDistinctColor, shouldRebalanceColors, spreadProjectColors } from '../lib/projects.mjs';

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

test('handleSetupRoute refuse /env pendant un cycle (409) mais l’autorise pendant un hook d’onboarding', async () => {
  const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-tool-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-repo-'));
  const savedKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-valid-123456';
  const git = (...args) => {
    const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')} a échoué : ${res.stderr || res.stdout}`);
    return res;
  };
  try {
    // 1. Pendant un cycle actif (isBusy === true), /env doit renvoyer 409 et laisser la clé intacte.
    const { ctx, sent } = makeCtx(toolRoot, { busy: true, body: { id: 'x' } });
    assert.equal(await call('POST', '/api/setup/project/remove', ctx), true);
    assert.equal(sent[0].status, 409);

    const busyEnv = makeCtx(toolRoot, { busy: true, body: { values: { OPENAI_API_KEY: 'sk-revoked-0000' } } });
    assert.equal(await call('POST', '/api/setup/env', busyEnv.ctx), true);
    assert.equal(busyEnv.sent[0].status, 409);
    assert.equal(process.env.OPENAI_API_KEY, 'sk-valid-123456');
    assert.equal(fs.existsSync(path.join(toolRoot, '.env')), false);

    // 2. Pendant un hook d'onboarding seul (activeSetupWrites > 0, isBusy === false), /env doit renvoyer 200.
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test AIM');
    git('config', 'user.email', 'test@exemple.com');
    fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
    git('add', 'README.md');
    git('commit', '-m', 'init');

    fs.mkdirSync(path.join(toolRoot, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(toolRoot, 'templates', 'run.mjs'), '// {{PROJECT_NAME}}\n// AIM_RUNNER_V2\n');
    const projectsFile = path.join(toolRoot, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify([{ id: 'p1', name: 'P1', path: dir, branch: 'main' }]));

    let resolveBodyRead;
    const bodyRead = new Promise((r) => { resolveBodyRead = r; });
    const sentProject = [];
    const projectCtx = {
      toolRoot,
      projectsFile,
      envFile: path.join(toolRoot, '.env'),
      envExampleFile: path.join(toolRoot, '.env.example'),
      port: 4100,
      isBusy: () => false,
      readJsonBody: async () => {
        resolveBodyRead();
        return { mode: 'edit', id: 'p1', entry: { name: 'P1', branch: 'main' }, commit: true };
      },
      sendJson: (_r, status, payload) => sentProject.push({ status, payload }),
    };

    const hookEnvSent = [];
    const hookEnvCtx = {
      ...projectCtx,
      readJsonBody: async () => ({ values: { OPENAI_API_KEY: 'sk-updated-7890' } }),
      sendJson: (_r, status, payload) => hookEnvSent.push({ status, payload }),
    };
    const concurrentRemoveSent = [];
    const concurrentRemoveCtx = {
      ...projectCtx,
      readJsonBody: async () => ({ id: 'p1' }),
      sendJson: (_r, status, payload) => concurrentRemoveSent.push({ status, payload }),
    };

    const reqProject = call('POST', '/api/setup/project', projectCtx);
    await bodyRead;
    await Promise.resolve();
    const reqRemove = call('POST', '/api/setup/project/remove', concurrentRemoveCtx);
    const reqEnv = call('POST', '/api/setup/env', hookEnvCtx);

    await Promise.all([reqProject, reqRemove, reqEnv]);

    assert.equal(sentProject[0].status, 200);
    assert.equal(concurrentRemoveSent[0].status, 409, 'activeSetupWrites doit bloquer les écritures projet concurrentes');
    assert.equal(hookEnvSent[0].status, 200);
    assert.equal(hookEnvSent[0].payload.ok, true);
    assert.equal(process.env.OPENAI_API_KEY, 'sk-updated-7890');
    assert.match(fs.readFileSync(path.join(toolRoot, '.env'), 'utf8'), /^OPENAI_API_KEY=sk-updated-7890$/m);
  } finally {
    if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedKey;
    fs.rmSync(toolRoot, { recursive: true, force: true });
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

test('couleurs : répartition uniforme sur le spectre et choix le plus éloigné', () => {
  assert.equal(hexToHue('#808080'), null);
  assert.equal(hexToHue('invalide'), null);
  assert.equal(Math.round(hexToHue(hslToHex(120))), 120);

  // Avec 0° et 180°, le plus grand écart est de 180° (milieu : 90° ou 270°).
  const picked = hexToHue(pickDistinctColor([hslToHex(0), hslToHex(180)]));
  const d0 = Math.min(Math.abs(picked - 0), 360 - Math.abs(picked - 0));
  const d180 = Math.min(Math.abs(picked - 180), 360 - Math.abs(picked - 180));
  assert.ok(d0 >= 85 && d180 >= 85, `teinte ${picked} trop proche de 0° ou 180°`);

  // Répartir 4 projets très proches donne des teintes espacées d'environ 90°.
  const close = [
    { id: 'a', color: hslToHex(10) },
    { id: 'b', color: hslToHex(15) },
    { id: 'c', color: hslToHex(20) },
    { id: 'd', color: hslToHex(25) },
  ];
  assert.equal(shouldRebalanceColors(close.map((p) => p.color)), true);
  const spread = spreadProjectColors(close);
  assert.equal(shouldRebalanceColors(spread.map((p) => p.color)), false);
  const hues = spread.map((p) => hexToHue(p.color)).sort((a, b) => a - b);
  for (let i = 0; i < hues.length; i++) {
    const next = hues[(i + 1) % hues.length];
    const gap = (next - hues[i] + 360) % 360;
    assert.ok(Math.abs(gap - 90) < 3, `écart inattendu : ${gap}°`);
  }
});

test('upsertProjectEntry autoColor rééquilibre les teintes à la création', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-colors-'));
  try {
    const projectsFile = path.join(dir, 'projects.json');
    upsertProjectEntry(projectsFile, { id: 'p1', path: path.join(dir, 'p1'), color: hslToHex(0) });
    upsertProjectEntry(projectsFile, { id: 'p2', path: path.join(dir, 'p2'), color: hslToHex(180) });
    const third = upsertProjectEntry(
      projectsFile,
      { id: 'p3', path: path.join(dir, 'p3') },
      { autoColor: true },
    );
    assert.equal(third.added, true);
    assert.equal(third.rebalanced, true);
    const saved = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
    const hues = saved.map((p) => hexToHue(p.color)).sort((a, b) => a - b);
    for (let i = 0; i < hues.length; i++) {
      const next = hues[(i + 1) % hues.length];
      const gap = (next - hues[i] + 360) % 360;
      assert.ok(Math.abs(gap - 120) < 3, `écart inattendu après ajout du 3e projet : ${gap}°`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute POST /api/setup/projects/colors répartit les couleurs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-colors-route-'));
  try {
    const projectsFile = path.join(dir, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify([
      { id: 'a', name: 'A', path: path.join(dir, 'a'), color: '#ff0000' },
      { id: 'b', name: 'B', path: path.join(dir, 'b'), color: '#ff1010' },
      { id: 'c', name: 'C', path: path.join(dir, 'c'), color: '#ff2020' },
    ]));
    const busyCtx = makeCtx(dir, { busy: true });
    await call('POST', '/api/setup/projects/colors', busyCtx.ctx);
    assert.equal(busyCtx.sent[0].status, 409);

    const { ctx, sent } = makeCtx(dir);
    assert.equal(await call('POST', '/api/setup/projects/colors', ctx), true);
    assert.equal(sent[0].status, 200);
    assert.equal(sent[0].payload.ok, true);
    assert.equal(sent[0].payload.projects.length, 3);
    const saved = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
    assert.equal(shouldRebalanceColors(saved.map((p) => p.color)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inferYunohostSuggestions déduit dossier voisin et hôte SSH par défaut', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-ynh-suggest-'));
  try {
    const appDir = path.join(dir, 'mon-app');
    const ynhDir = path.join(dir, 'mon-app_ynh');
    fs.mkdirSync(appDir);
    fs.mkdirSync(ynhDir);

    const suggestions = await inferYunohostSuggestions(appDir, {
      ynhSuffix: '_ynh',
      existingProjects: [
        { id: 'a', ynhSshHost: 'serveur-ynh' },
        { id: 'b', ynhSshHost: 'serveur-ynh' },
        { id: 'c', ynhSshHost: 'autre-hote' },
      ],
      defaultSshHost: 'fallback-hote',
    });
    assert.equal(suggestions.ynhAppName, 'mon-app');
    assert.equal(suggestions.ynhPath, ynhDir);
    assert.equal(suggestions.ynhSshHost, 'serveur-ynh');
    assert.equal(suggestions.ynhBranch, 'main');
    assert.equal(suggestions.ynhSuffix, '_ynh');

    const withFallback = await inferYunohostSuggestions(appDir, {
      ynhSuffix: 'YNH',
      existingProjects: [],
      defaultSshHost: 'admin@ynh.exemple.fr',
    });
    assert.equal(withFallback.ynhPath, '');
    assert.equal(withFallback.ynhPathCandidate, path.join(dir, 'mon-appYNH'));
    assert.equal(withFallback.ynhSshHost, 'admin@ynh.exemple.fr');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute POST /api/setup/project valide l’entrée avant de modifier les fichiers ou d’initialiser git', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-validate-'));
  try {
    const projectDir = path.join(dir, 'mon-projet');
    fs.mkdirSync(projectDir);
    const projectsFile = path.join(dir, 'projects.json');
    fs.writeFileSync(projectsFile, '[]');

    const { ctx, sent } = makeCtx(dir, {
      body: {
        mode: 'add',
        path: projectDir,
        initGit: true,
        entry: { name: 'Mon Projet', branch: 'main', color: 'pas-une-couleur' },
      },
    });
    ctx.toolRoot = root;
    ctx.projectsFile = projectsFile;

    assert.equal(await call('POST', '/api/setup/project', ctx), true);
    assert.equal(sent[0].status, 400);
    assert.match(sent[0].payload.error, /Couleur invalide/);
    assert.equal(fs.existsSync(path.join(projectDir, '.git')), false);
    assert.equal(fs.existsSync(path.join(projectDir, 'scripts', 'auto-improve', 'config.json')), false);

    // Un identifiant déjà pris sur un autre dossier est refusé avant toute écriture.
    const existingDir = path.join(dir, 'existant');
    fs.mkdirSync(existingDir);
    fs.writeFileSync(projectsFile, JSON.stringify([{ id: 'pris', name: 'Existant', path: existingDir, branch: 'main' }]));
    const dupCtx = makeCtx(dir, {
      body: {
        mode: 'add',
        id: 'pris',
        path: projectDir,
        initGit: true,
        entry: { name: 'Autre', branch: 'main', color: '#38bdf8' },
      },
    });
    dupCtx.ctx.toolRoot = root;
    dupCtx.ctx.projectsFile = projectsFile;
    await call('POST', '/api/setup/project', dupCtx.ctx);
    assert.equal(dupCtx.sent[0].status, 400);
    assert.match(dupCtx.sent[0].payload.error, /déjà utilisé/);
    assert.equal(fs.existsSync(path.join(projectDir, '.git')), false);
    assert.equal(fs.existsSync(path.join(projectDir, 'scripts', 'auto-improve', 'config.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setup.js : viewProjects échappe p.workflow avec esc()', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'setup.js'), 'utf8');
  assert.match(src, /GitHub Actions\$\{p\.workflow \? ` \(\$\{esc\(p\.workflow\)\}\)` : ''\}/);
});

test('writeEnvValues : une coupure pendant writeFileSync ne tronque pas .env existant', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-env-atomic-'));
  const savedPort = process.env.PORT;
  const envFile = path.join(dir, '.env');
  const envExampleFile = path.join(dir, '.env.example');
  const initialEnv = 'ANTHROPIC_API_KEY=sk-ant-1234567890\nPORT=4100\n';
  fs.writeFileSync(envFile, initialEnv, { encoding: 'utf8', mode: 0o600 });
  const origWriteFileSync = fs.writeFileSync.bind(fs);
  t.mock.method(fs, 'writeFileSync', (target, _data, opts) => {
    origWriteFileSync(target, 'PORT=', opts);
    throw new Error('ENOSPC: écriture interrompue');
  });
  try {
    assert.throws(
      () => writeEnvValues(envFile, envExampleFile, { PORT: '4200' }),
      /ENOSPC/,
    );
    assert.equal(fs.readFileSync(envFile, 'utf8'), initialEnv);
    const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleSetupRoute exige AIM_ADMIN_TOKEN sur les routes sensibles et d’écriture', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-setup-auth-'));
  const savedToken = process.env.AIM_ADMIN_TOKEN;
  const savedPort = process.env.PORT;
  process.env.AIM_ADMIN_TOKEN = 'secret-token-123';
  const callWithReq = (method, pathname, ctx, { headers = {}, remoteAddress = '127.0.0.1', search = '' } = {}) => handleSetupRoute(
    { method, headers, socket: { remoteAddress } },
    { headersSent: false },
    new URL(`http://127.0.0.1:4100${pathname}${search}`),
    ctx,
  );
  const localHeaders = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:4100' };

  try {
    fs.writeFileSync(path.join(dir, 'projects.json'), '[]');

    // Sans jeton : POST /api/setup/env doit être refusé (401) et ne pas écrire .env
    const envCtx = makeCtx(dir, { body: { values: { PORT: '4200' } } });
    assert.equal(await callWithReq('POST', '/api/setup/env', envCtx.ctx, { headers: localHeaders }), true);
    assert.equal(envCtx.sent[0].status, 401);
    assert.equal(envCtx.sent[0].payload.authRequired, true);
    assert.equal(fs.existsSync(path.join(dir, '.env')), false);

    // Sans jeton : /api/setup/browse, /api/setup/project, /api/setup/project/remove refusés (401)
    for (const [method, pathname] of [
      ['GET', '/api/setup/browse'],
      ['POST', '/api/setup/project'],
      ['POST', '/api/setup/project/remove'],
      ['POST', '/api/setup/inspect'],
    ]) {
      const { ctx, sent } = makeCtx(dir, { body: { id: 'x' } });
      assert.equal(await callWithReq(method, pathname, ctx, { headers: localHeaders }), true);
      assert.equal(sent[0].status, 401, `${method} ${pathname} doit renvoyer 401`);
    }

    // Lecture générale GET /api/setup reste accessible (résumé sans secrets)
    const summaryCtx = makeCtx(dir);
    assert.equal(await callWithReq('GET', '/api/setup', summaryCtx.ctx, { headers: localHeaders }), true);
    assert.equal(summaryCtx.sent[0].status, 200);

    // Avec un jeton valide (X-Admin-Token ou Bearer) : autorisé
    const okEnvCtx = makeCtx(dir, { body: { values: { PORT: '4200' } } });
    assert.equal(await callWithReq('POST', '/api/setup/env', okEnvCtx.ctx, {
      headers: { ...localHeaders, 'x-admin-token': 'secret-token-123' },
    }), true);
    assert.equal(okEnvCtx.sent[0].status, 200);
    assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /^PORT=4200$/m);

    const bearerBrowseCtx = makeCtx(dir);
    assert.equal(await callWithReq('GET', '/api/setup/browse', bearerBrowseCtx.ctx, {
      headers: { ...localHeaders, authorization: 'Bearer secret-token-123' },
      search: `?dir=${encodeURIComponent(dir)}`,
    }), true);
    assert.equal(bearerBrowseCtx.sent[0].status, 200);
  } finally {
    if (savedToken === undefined) delete process.env.AIM_ADMIN_TOKEN;
    else process.env.AIM_ADMIN_TOKEN = savedToken;
    if (savedPort === undefined) delete process.env.PORT;
    else process.env.PORT = savedPort;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareProjectFiles : changer une vérification garde le libellé et le délai des autres', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-checks-'));
  try {
    const file = path.join(dir, 'scripts', 'auto-improve', 'config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const slow = { label: 'Tests longs', command: 'npm test', timeoutMs: 900000 };
    fs.writeFileSync(file, JSON.stringify({ checks: [slow] }));
    prepareProjectFiles({ toolRoot: path.join(import.meta.dirname, '..'), dir, name: 'Essai', configEdits: { checks: { jsLint: true, commands: ['npm test', 'npm run lint'] } } });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).checks, [
      { label: 'node --check', kind: 'js-lint' }, slow, { label: 'npm run lint', command: 'npm run lint' },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareProjectFiles : un config.json mal formé est signalé et reste intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-config-'));
  try {
    const file = path.join(dir, 'scripts', 'auto-improve', 'config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ "issuePipeline": false, }');
    const toolRoot = path.join(import.meta.dirname, '..');
    assert.throws(() => prepareProjectFiles({ toolRoot, dir, name: 'Essai' }), /mal formé/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ "issuePipeline": false, }');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['config.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('l’assistant de configuration envoie le jeton d’administration saisi dans Paramètres', async () => {
  const read = (f) => fs.readFileSync(path.join(import.meta.dirname, '..', 'public', f), 'utf8');
  const source = read('app.js').match(/function adminTokenHeader\(\)[\s\S]*?\n\}\r?\n[\s\S]*?async function postJson[\s\S]*?\n\}\r?\n/)[0];
  const calls = [];
  const post = new Function('fetch', 'sessionStorage', `${source}; return postJson;`)(
    async (url, options) => { calls.push([url, options.headers['X-Admin-Token']]); return { ok: true, status: 200, json: async () => ({}) }; },
    { getItem: () => 'jeton' },
  );
  await post('/api/setup/env', {});
  assert.deepEqual(calls, [['/api/setup/env', 'jeton']]);
  assert.match(read('setup.js'), /\/api\/setup\/browse\?\$\{q\}`, \{ headers: adminTokenHeader\(\) \}/);
});

test('upsertProjectEntry et spreadProjectColorsFile sérialisent les écritures concurrentes inter-processus', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-concurrent-'));
  const sigDir = path.join(dir, 'sig');
  fs.mkdirSync(sigDir);
  try {
    const projectsFile = path.join(dir, 'projects.json');
    upsertProjectEntry(projectsFile, { id: 'p0', path: path.join(dir, 'p0'), name: 'P0', color: '#38bdf8' });
    const onboardUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'lib', 'onboard.mjs')).href;
    const goFile = path.join(sigDir, 'go');

    const runWorker = (idx, body) => new Promise((resolve, reject) => {
      const readyFile = path.join(sigDir, `ready-${idx}`);
      const script = [
        `import fs from 'node:fs';`,
        `import { upsertProjectEntry, spreadProjectColorsFile } from ${JSON.stringify(onboardUrl)};`,
        `const wait = new Int32Array(new SharedArrayBuffer(4));`,
        `fs.writeFileSync(${JSON.stringify(readyFile)}, '1');`,
        `while (!fs.existsSync(${JSON.stringify(goFile)})) Atomics.wait(wait, 0, 0, 2);`,
        body,
      ].join('\n');
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    });

    const workers = [];
    for (let i = 1; i <= 5; i += 1) {
      const projPath = path.join(dir, `p${i}`);
      workers.push(runWorker(
        i,
        `upsertProjectEntry(${JSON.stringify(projectsFile)}, { id: 'p${i}', path: ${JSON.stringify(projPath)}, name: 'P${i}' }, { autoColor: true });`,
      ));
    }
    workers.push(runWorker(6, `spreadProjectColorsFile(${JSON.stringify(projectsFile)});`));

    // Attend que tous les processus soient prêts puis les libère simultanément.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const readyCount = fs.readdirSync(sigDir).filter((f) => f.startsWith('ready-')).length;
      if (readyCount === 6) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    fs.writeFileSync(goFile, '1');

    const results = await Promise.all(workers);
    for (const r of results) {
      assert.equal(r.code, 0, `Un processus a échoué : ${r.stderr}`);
    }

    const list = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
    const ids = list.map((p) => p.id).sort();
    assert.deepEqual(ids, ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
    const leftover = fs.readdirSync(dir).filter((f) => f !== 'projects.json' && f !== 'sig');
    assert.deepEqual(leftover, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un verrou laissé par un programme disparu ne bloque pas l’ajout d’un projet', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-dead-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projectsFile = path.join(dir, 'projects.json');
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve) => { gone.on('close', resolve); });
  fs.writeFileSync(`${projectsFile}.lock`, `${gone.pid}\n`);
  const before = Date.now();
  upsertProjectEntry(projectsFile, { id: 'p0', path: path.join(dir, 'p0'), name: 'P0' });
  assert.ok(Date.now() - before < 5000);
  assert.equal(fs.existsSync(`${projectsFile}.lock`), false);
});

test('upsertProjectEntry attend la libération d’un verrou ancien sans écraser un rééquilibrage en cours', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-stale-lock-'));
  try {
    const projectsFile = path.join(dir, 'projects.json');
    upsertProjectEntry(projectsFile, { id: 'p0', path: path.join(dir, 'p0'), name: 'P0', color: '#38bdf8' });
    const onboardUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'lib', 'onboard.mjs')).href;
    const pausedFile = path.join(dir, 'paused');
    const resumeFile = path.join(dir, 'resume');
    const addedFile = path.join(dir, 'added');

    const spawnScript = (script) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    });

    const rebalancePromise = spawnScript([
      `import fs from 'node:fs';`,
      `const origReadFileSync = fs.readFileSync;`,
      `fs.readFileSync = function patchedRead(target, ...rest) {`,
      `  const res = origReadFileSync.call(this, target, ...rest);`,
      `  if (target === ${JSON.stringify(projectsFile)}) {`,
      `    fs.writeFileSync(${JSON.stringify(pausedFile)}, '1');`,
      `    const wait = new Int32Array(new SharedArrayBuffer(4));`,
      `    while (!fs.existsSync(${JSON.stringify(resumeFile)})) Atomics.wait(wait, 0, 0, 10);`,
      `  }`,
      `  return res;`,
      `};`,
      `const { spreadProjectColorsFile } = await import(${JSON.stringify(onboardUrl)});`,
      `spreadProjectColorsFile(${JSON.stringify(projectsFile)});`,
    ].join('\n'));

    const deadline = Date.now() + 5000;
    while (!fs.existsSync(pausedFile)) {
      if (Date.now() > deadline) throw new Error('Le rééquilibrage ne s’est pas mis en pause.');
      await new Promise((r) => setTimeout(r, 10));
    }

    // Antidate le verrou de 60 s pour simuler une suspension prolongée du détenteur.
    const lockFile = `${projectsFile}.lock`;
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockFile, past, past);

    const addPromise = spawnScript([
      `import fs from 'node:fs';`,
      `import { upsertProjectEntry } from ${JSON.stringify(onboardUrl)};`,
      `upsertProjectEntry(${JSON.stringify(projectsFile)}, { id: 'p1', path: ${JSON.stringify(path.join(dir, 'p1'))}, name: 'P1' }, { autoColor: true });`,
      `fs.writeFileSync(${JSON.stringify(addedFile)}, '1');`,
    ].join('\n'));

    // L'ajout doit rester bloqué tant que le verrou est détenu.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(fs.existsSync(addedFile), false, 'L’ajout ne doit pas contourner un verrou encore détenu');

    fs.writeFileSync(resumeFile, '1');
    const [rebalanceRes, addRes] = await Promise.all([rebalancePromise, addPromise]);
    assert.equal(rebalanceRes.code, 0, `Rééquilibrage en échec : ${rebalanceRes.stderr}`);
    assert.equal(addRes.code, 0, `Ajout en échec : ${addRes.stderr}`);

    const list = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
    assert.deepEqual(list.map((p) => p.id).sort(), ['p0', 'p1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commitPreparedFiles et POST /api/setup/project/runner ne bloquent pas la boucle d’événements', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-commit-async-'));
  const git = (...args) => {
    const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')} a échoué : ${res.stderr || res.stdout}`);
    return res;
  };
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test AIM');
    git('config', 'user.email', 'test@exemple.com');
    fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
    git('add', 'README.md');
    git('commit', '-m', 'init');

    fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');

    let timerFired = false;
    const timer = setTimeout(() => { timerFired = true; }, 0);
    const res = await commitPreparedFiles(dir, 'chore: test async');
    clearTimeout(timer);

    assert.equal(res.ok, true, res.error);
    assert.equal(res.committed, true);
    assert.equal(timerFired, true, 'la boucle d’événements a été bloquée pendant commitPreparedFiles');

    // Vérifie aussi l'appel via POST /api/setup/project/runner avec await.
    const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-tool-'));
    try {
      fs.mkdirSync(path.join(toolRoot, 'templates'), { recursive: true });
      fs.writeFileSync(path.join(toolRoot, 'templates', 'run.mjs'), '// {{PROJECT_NAME}}\n');
      const projectsFile = path.join(toolRoot, 'projects.json');
      fs.writeFileSync(projectsFile, JSON.stringify([{ id: 'p1', name: 'P1', path: dir, branch: 'main' }]));

      const sent = [];
      const ctx = {
        toolRoot,
        projectsFile,
        envFile: path.join(toolRoot, '.env'),
        envExampleFile: path.join(toolRoot, '.env.example'),
        port: 4100,
        isBusy: () => false,
        readJsonBody: async () => ({ id: 'p1', commit: true }),
        sendJson: (_r, status, payload) => sent.push({ status, payload }),
      };

      let routeTimerFired = false;
      const routeTimer = setTimeout(() => { routeTimerFired = true; }, 0);
      await handleSetupRoute({ method: 'POST' }, { headersSent: false }, new URL('http://localhost/api/setup/project/runner'), ctx);
      clearTimeout(routeTimer);

      assert.equal(sent[0].status, 200);
      assert.deepEqual(sent[0].payload, { ok: true, commit: { ok: true, committed: true } });
      assert.equal(routeTimerFired, true, 'la boucle d’événements a été bloquée sur /api/setup/project/runner');
    } finally {
      fs.rmSync(toolRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commitPreparedFiles laisse un hook pre-commit lent terminer sans laisser .git/index.lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-commit-hook-'));
  const git = (...args) => {
    const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')} a échoué : ${res.stderr || res.stdout}`);
    return res;
  };
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test AIM');
    git('config', 'user.email', 'test@exemple.com');
    fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
    git('add', 'README.md');
    git('commit', '-m', 'init');

    const hookPath = path.join(dir, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(
      hookPath,
      '#!/bin/sh\nif [ ! -f .git/hook-ran ]; then\n  touch .git/hook-ran\n  sleep 3\nfi\n',
      { mode: 0o755 },
    );

    fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n');
    const first = await commitPreparedFiles(dir, 'chore: hook lent', { timeoutMs: 2500 });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.committed, true);
    assert.equal(fs.existsSync(path.join(dir, '.git', 'index.lock')), false, '.git/index.lock ne doit pas subsister');

    fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n*.log\n');
    const second = await commitPreparedFiles(dir, 'chore: second commit');
    assert.equal(second.ok, true, second.error);
    assert.equal(second.committed, true);
  } finally {
    for (let i = 0; i < 15; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if ((err.code !== 'EPERM' && err.code !== 'EBUSY') || i === 14) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }
});

test('handleSetupRoute refuse une mise à jour concurrente du runner (409) et commitPreparedFiles sérialise par dépôt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-concurrent-runner-'));
  const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-tool-concurrent-'));
  const git = (...args) => {
    const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')} a échoué : ${res.stderr || res.stdout}`);
    return res;
  };
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test AIM');
    git('config', 'user.email', 'test@exemple.com');
    fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
    git('add', 'README.md');
    git('commit', '-m', 'init');

    fs.mkdirSync(path.join(toolRoot, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(toolRoot, 'templates', 'run.mjs'), '// {{PROJECT_NAME}}\n// AIM_RUNNER_V2\n');
    const projectsFile = path.join(toolRoot, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify([{ id: 'p1', name: 'P1', path: dir, branch: 'main' }]));

    let resolveBody1Read;
    const body1Read = new Promise((r) => { resolveBody1Read = r; });

    const sent1 = [];
    const ctx1 = {
      toolRoot,
      projectsFile,
      envFile: path.join(toolRoot, '.env'),
      envExampleFile: path.join(toolRoot, '.env.example'),
      port: 4100,
      isBusy: () => false,
      readJsonBody: async () => {
        resolveBody1Read();
        return { mode: 'edit', id: 'p1', entry: { name: 'P1', branch: 'main' }, commit: true };
      },
      sendJson: (_r, status, payload) => sent1.push({ status, payload }),
    };

    const sent2 = [];
    const ctx2 = {
      ...ctx1,
      readJsonBody: async () => ({ id: 'p1', commit: true }),
      sendJson: (_r, status, payload) => sent2.push({ status, payload }),
    };

    const req1 = handleSetupRoute({ method: 'POST' }, { headersSent: false }, new URL('http://localhost/api/setup/project'), ctx1);
    await body1Read;
    await Promise.resolve();
    const req2 = handleSetupRoute({ method: 'POST' }, { headersSent: false }, new URL('http://localhost/api/setup/project/runner'), ctx2);

    await Promise.all([req1, req2]);

    assert.equal(sent1[0].status, 200);
    assert.equal(sent1[0].payload.commit.ok, true, sent1[0].payload.commit.error);
    assert.equal(sent2[0].status, 409, 'la requête concurrente doit être refusée en 409');
    assert.match(sent2[0].payload.error, /opération est en cours/);

    // Une fois la première opération terminée, une nouvelle mise à jour du runner passe à nouveau.
    const sent3 = [];
    fs.writeFileSync(path.join(toolRoot, 'templates', 'run.mjs'), '// {{PROJECT_NAME}}\n// AIM_RUNNER_V2\n// v2\n');
    await handleSetupRoute({ method: 'POST' }, { headersSent: false }, new URL('http://localhost/api/setup/project/runner'), {
      ...ctx1,
      readJsonBody: async () => ({ id: 'p1', commit: true }),
      sendJson: (_r, status, payload) => sent3.push({ status, payload }),
    });
    assert.equal(sent3[0].status, 200);
    assert.equal(sent3[0].payload.commit.ok, true, sent3[0].payload.commit.error);
    assert.equal(sent3[0].payload.commit.committed, true);

    // Deux appels directs concurrents à commitPreparedFiles sur le même dépôt sont sérialisés.
    fs.writeFileSync(path.join(dir, '.gitignore'), '.auto-improve/\n*.tmp\n');
    const c1 = commitPreparedFiles(dir, 'chore: commit 1');
    const c2 = commitPreparedFiles(dir, 'chore: commit 2');
    const [r1, r2] = await Promise.all([c1, c2]);
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.ok, true, r2.error);
  } finally {
    fs.rmSync(toolRoot, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
