import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inferYunohostSuggestions, testSshConnection } from '../lib/setup.mjs';
import { handleSetupRoute } from '../lib/setup-routes.mjs';
import { upsertProjectEntry } from '../lib/onboard.mjs';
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
