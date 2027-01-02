import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { loadPilot, savePilot } from '../lib/pilot.mjs';
import { buildQueue, switchEngine } from '../lib/queue.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import {
  CONFIG_SCHEMA,
  validateFieldValue,
  createAppConfigStore,
  DEFAULT_CONFIG,
  SECRET_MASK,
  sanitizeStoredConfig,
} from '../lib/app-config.mjs';
import { checkAdminAccess, handleAppConfigRoute } from '../lib/app-config-routes.mjs';
import { validateRequestSecurity } from '../lib/http-security.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aim-config-test-'));
}

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    headersSent: false,
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(chunk = '') {
      this.body += chunk;
    },
  };
  return res;
}

function makeMockReq({ method = 'GET', url = '/api/config', headers = {}, remoteAddress = '127.0.0.1', body = null } = {}) {
  const stream = Readable.from(body ? [JSON.stringify(body)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = headers;
  stream.socket = { remoteAddress };
  return stream;
}

test('app-config : choix mémorisé du pilote et réglages du cycle applicables à chaud', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'pilot.json');
  const store = createAppConfigStore({
    configFile: path.join(dir, 'app-config.json'),
    historyFile: path.join(dir, 'app-config-history.json'),
  });
  const pilot = await loadPilot(file, null);
  const mode = () => pilot.mode ?? store.get('behavior.defaultPilotMode');
  assert.equal(mode(), 'off');
  assert.equal(store.update({
    'behavior.defaultPilotMode': 'suggest',
    'behavior.enabledProviders': ['claude', 'codex'],
    'behavior.defaultReviewProvider': 'codex',
    'behavior.defaultReviewModel': 'modele-personnalise:high',
    'features.autoCheckUpdates': false,
    'features.allowSkipStep': false,
  }).ok, true);
  assert.equal(mode(), 'suggest');
  await savePilot(file, pilot);
  assert.equal((await loadPilot(file, null)).mode, null);
  await savePilot(file, { ...pilot, mode: 'off' });
  assert.equal((await loadPilot(file, null)).mode, 'off');
  assert.equal(store.getPublic()['features.autoCheckUpdates'], false);
  assert.equal(store.getPublic()['features.allowSkipStep'], false);
  assert.equal(store.update({ 'behavior.enabledProviders': ['inconnu'] }).ok, false);
  assert.equal(store.update({ 'behavior.defaultReviewModel': 'x'.repeat(151) }).ok, false);
  assert.equal(store.update({ 'behavior.directIssuePrompt': '' }).ok, false);
  assert.match(store.get('behavior.directIssuePrompt'), /Corrige les problèmes signalés.+pousser sur/);
  assert.equal(store.getPublic()['behavior.directIssuePrompt'], undefined);

  const [step] = buildQueue({
    projects: ['test'], catalogIterations: 1, provider: 'claude', review: true,
    enabledProviders: store.get('behavior.enabledProviders'),
    reviewProvider: store.get('behavior.defaultReviewProvider'),
    reviewModel: store.get('behavior.defaultReviewModel'),
  }, [{ id: 'test' }]);
  assert.equal(step.review, 'codex');
  assert.equal(step.reviewModel, 'modele-personnalise:high');
  assert.equal(step.args.at(-1), step.reviewModel);
  switchEngine(step, 'codex', store.get('behavior.enabledProviders'));
  assert.equal(step.review, 'claude');
  assert.equal(step.reviewModel, 'sonnet');
});

test('app-config : textes des actions sur la sélection validés et exposés à chaud', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createAppConfigStore({
    configFile: path.join(dir, 'app-config.json'),
    historyFile: path.join(dir, 'app-config-history.json'),
  });
  const key = 'content.directIssueFixAllTooltip';
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const [id, actionKey] of [
    ['btn-commit-all', 'content.commitSelectedLabel'],
    ['btn-push-all', 'content.pushSelectedLabel'],
    ['btn-fix-all-issues', 'content.directIssueFixAll'],
  ]) {
    const label = html.match(new RegExp(`id="${id}"[^>]*>([^<]+)</button>`))?.[1];
    assert.match(label, /la sélection/);
    assert.equal(label, store.getPublic()[actionKey]);
    assert.equal(store.update({ [actionKey]: '' }).ok, false);
    assert.equal(store.update({ [actionKey]: 'x'.repeat(61) }).ok, false);
    assert.equal(store.update({ [actionKey]: 'Appliquer aux projets cochés' }).ok, true);
    assert.equal(store.getPublic()[actionKey], 'Appliquer aux projets cochés');
  }
  assert.match(store.getPublic()[key], /issues GitHub ouvertes des projets cochés/);
  assert.equal(html.match(/id="btn-fix-all-issues"[^>]* title="([^"]+)"/)?.[1], store.getPublic()[key]);
  assert.equal(store.update({ [key]: '' }).ok, false);
  assert.equal(store.update({ [key]: 'x'.repeat(241) }).ok, false);
  const tooltip = 'Traiter les issues ouvertes des projets sélectionnés.';
  assert.equal(store.update({ [key]: tooltip }).ok, true);
  assert.equal(store.getPublic()[key], tooltip);
});

test('app-config : remplace les anciens textes par défaut de la correction groupée', () => {
  const anciensTextes = {
    'content.directIssueFixAll': 'Tout corriger',
    'content.directIssueFixAllTooltip': 'Lancer la correction directe des issues GitHub ouvertes de tous les projets liés à GitHub, y compris les projets décochés.',
  };
  const { values } = sanitizeStoredConfig({ values: anciensTextes });
  for (const key of Object.keys(anciensTextes)) assert.equal(values[key], DEFAULT_CONFIG[key]);

  const textePersonnalise = 'Corriger les problèmes des projets cochés';
  const personnalisee = sanitizeStoredConfig({ values: { 'content.directIssueFixAll': textePersonnalise } });
  assert.equal(personnalisee.values['content.directIssueFixAll'], textePersonnalise);
});

test('app-config : réglages de la note des modèles validés et exposés à chaud', () => {
  const dir = makeTmpDir();
  try {
    const configFile = path.join(dir, 'app-config.json');
    const historyFile = path.join(dir, 'app-config-history.json');
    const store = createAppConfigStore({ configFile, historyFile });
    assert.equal(store.getPublic()['features.showModelResults'], true);
    assert.equal(store.get('behavior.modelResultsRunLimit'), 30);
    assert.equal(store.getPublic()['behavior.modelResultsMinSteps'], 1);
    assert.equal(store.getPublic()['content.modelResultsBadge'], '{note} %');
    assert.equal(store.update({ 'behavior.modelResultsRunLimit': 31 }).ok, false);
    assert.equal(store.update({ 'behavior.modelResultsMinSteps': 0 }).ok, false);
    assert.equal(store.update({ 'content.modelResultsLabel': '' }).ok, false);
    assert.equal(store.update({ 'content.modelResultsBadge': '{succes}/{total}' }).ok, false);

    const values = {
      'features.showModelResults': false,
      'behavior.modelResultsRunLimit': 10,
      'behavior.modelResultsMinSteps': 5,
      'content.modelResultsBadge': '{note}/100',
      'content.modelResultsLabel': '{succes}/{total} réussites',
    };
    assert.equal(store.update(values).ok, true);
    for (const [key, value] of Object.entries(values)) {
      assert.equal(store.get(key), value);
      assert.equal(store.getPublic()[key], value);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : fallback sur DEFAULT_CONFIG si fichier absent ou corrompu', () => {
  const dir = makeTmpDir();
  try {
    const configFile = path.join(dir, 'app-config.json');
    const historyFile = path.join(dir, 'app-config-history.json');

    // Fichier absent
    const store1 = createAppConfigStore({ configFile, historyFile });
    assert.equal(store1.get('appearance.accentColor'), DEFAULT_CONFIG['appearance.accentColor']);
    assert.equal(store1.get('performance.pilotIntervalSec'), 300);

    // Fichier JSON corrompu
    fs.writeFileSync(configFile, '{invalid json', 'utf8');
    const store2 = createAppConfigStore({ configFile, historyFile });
    assert.equal(store2.get('appearance.accentColor'), DEFAULT_CONFIG['appearance.accentColor']);
    assert.ok(store2.getAdminPayload().warnings.length > 0);

    // Champ invalide dans un JSON syntaxiquement valide
    fs.writeFileSync(configFile, JSON.stringify({
      values: {
        'appearance.accentColor': 'not-a-color',
        'performance.pilotIntervalSec': 999999,
        'content.idleHeadline': 'Prêt !',
      },
    }), 'utf8');
    const store3 = createAppConfigStore({ configFile, historyFile });
    assert.equal(store3.get('appearance.accentColor'), DEFAULT_CONFIG['appearance.accentColor']);
    assert.equal(store3.get('performance.pilotIntervalSec'), 300);
    assert.equal(store3.get('content.idleHeadline'), 'Prêt !');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : validation, persistance, rechargement à chaud et historique/restauration', () => {
  const dir = makeTmpDir();
  try {
    const configFile = path.join(dir, 'app-config.json');
    const historyFile = path.join(dir, 'app-config-history.json');
    const store = createAppConfigStore({ configFile, historyFile });

    let notified = 0;
    assert.equal(store.get('features.requireNewDeployCommit'), true);
    assert.equal(store.getPublic()['features.requireNewDeployCommit'], undefined);
    assert.equal(store.get('features.allowBatchDeploy'), true);
    assert.equal(store.getPublic()['features.allowBatchDeploy'], true);
    assert.equal(store.get('features.stopBatchDeployOnFailure'), false);
    assert.equal(store.getPublic()['features.stopBatchDeployOnFailure'], undefined);
    assert.equal(store.get('content.deploySelectedLabel'), 'Déployer la sélection');
    assert.equal(store.getPublic()['content.deploySelectedLabel'], 'Déployer la sélection');
    assert.equal(store.get('features.showVitrine'), true);
    assert.equal(store.getPublic()['features.showVitrine'], true);
    assert.equal(store.get('vitrine.browserPath'), '');
    assert.equal(store.getPublic()['vitrine.browserPath'], undefined);
    assert.equal(store.get('vitrine.captureWidth'), DEFAULT_CONFIG['vitrine.captureWidth']);
    assert.equal(store.get('vitrine.settleMs'), DEFAULT_CONFIG['vitrine.settleMs']);
    assert.equal(store.get('vitrine.captureTimeoutSec'), DEFAULT_CONFIG['vitrine.captureTimeoutSec']);
    assert.equal(store.get('vitrine.imageQuality'), DEFAULT_CONFIG['vitrine.imageQuality']);
    assert.equal(store.get('vitrine.verifyOnline'), true);
    assert.equal(store.get('features.allowBatchIssue'), true);
    assert.equal(store.getPublic()['features.allowBatchIssue'], true);
    assert.equal(store.get('features.batchIssueRunByDefault'), true);
    assert.equal(store.getPublic()['features.batchIssueRunByDefault'], true);
    assert.equal(store.get('content.batchIssueButtonLabel'), 'Appliquer à la sélection');
    assert.equal(store.getPublic()['content.batchIssueButtonLabel'], 'Appliquer à la sélection');
    assert.equal(store.get('behavior.batchIssueLabel'), 'source:auto-improve');
    assert.equal(store.getPublic()['behavior.batchIssueLabel'], undefined);
    assert.equal(store.get('behavior.batchIssueMaxProjects'), 10);
    assert.equal(store.getPublic()['behavior.batchIssueMaxProjects'], 10);
    assert.equal(store.get('features.showStepSummary'), true);
    assert.equal(store.getPublic()['features.showStepSummary'], true);
    assert.equal(store.get('features.defaultBalancePasses'), false);
    assert.equal(store.getPublic()['features.defaultBalancePasses'], false);
    const unsubscribe = store.onChange(() => { notified += 1; });

    // Validation stricte
    const bad = store.update({
      'appearance.accentColor': 'blue',
      'performance.saveIntervalSec': 1,
      'content.deployCurrent': 'a'.repeat(241),
      'unknown.key': 42,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.length, 4);
    assert.equal(notified, 0);

    // Mise à jour valide
    const ok1 = store.update({
      'appearance.accentColor': '#112233',
      'features.showNativeTerminals': false,
      'features.requireNewDeployCommit': false,
      'content.deployCurrent': 'Version déjà installée',
      'performance.pilotIntervalSec': 120,
    }, { actor: 'admin-test' });
    assert.equal(ok1.ok, true);
    assert.equal(ok1.changed, true);
    assert.equal(ok1.version, 1);
    assert.equal(notified, 1);
    assert.equal(store.get('features.requireNewDeployCommit'), false);
    assert.equal(store.get('content.deployCurrent'), 'Version déjà installée');

    // Rechargement depuis le disque
    const reloaded = createAppConfigStore({ configFile, historyFile });
    assert.equal(reloaded.get('appearance.accentColor'), '#112233');
    assert.equal(reloaded.get('features.showNativeTerminals'), false);
    assert.equal(reloaded.get('performance.pilotIntervalSec'), 120);

    // Seconde modification puis restauration de la v1
    const ok2 = store.update({ 'appearance.accentColor': '#445566' });
    assert.equal(ok2.version, 2);
    const rev1 = store.getAdminPayload().history.find((h) => h.version === 1);
    assert.ok(rev1);

    const restored = store.restoreRevision(rev1.id);
    assert.equal(restored.ok, true);
    assert.equal(store.get('appearance.accentColor'), '#112233');
    assert.equal(store.getAdminPayload().version, 3);

    // Réinitialisation par section
    const resetSec = store.reset({ section: 'appearance' });
    assert.equal(resetSec.ok, true);
    assert.equal(store.get('appearance.accentColor'), DEFAULT_CONFIG['appearance.accentColor']);
    assert.equal(store.get('performance.pilotIntervalSec'), 120);

    unsubscribe();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : masquage des secrets et import/export JSON', () => {
  const dir = makeTmpDir();
  try {
    const configFile = path.join(dir, 'app-config.json');
    const historyFile = path.join(dir, 'app-config-history.json');
    const store = createAppConfigStore({ configFile, historyFile });

    const secret = 'super-secret-hmac-value-9876';
    const res = store.update({
      'integrations.apiWebhookSecret': secret,
      'integrations.apiWebhookUrl': 'https://hooks.exemple.fr/aim',
      'content.appTitle': 'Mon AIM',
    });
    assert.equal(res.ok, true);

    // Aucun secret en clair dans admin payload, public payload, historique ou export
    const admin = store.getAdminPayload();
    assert.equal(admin.values['integrations.apiWebhookSecret'], SECRET_MASK);
    assert.equal(admin.secrets['integrations.apiWebhookSecret'].set, true);
    assert.equal(admin.secrets['integrations.apiWebhookSecret'].hint, '…9876');
    assert.ok(!JSON.stringify(admin).includes(secret));

    const pub = store.getPublic();
    assert.equal(pub['integrations.apiWebhookSecret'], undefined);
    assert.equal(pub['integrations.apiWebhookUrl'], undefined);
    assert.equal(pub['content.appTitle'], 'Mon AIM');

    const exported = store.exportJson();
    assert.equal(exported.values['integrations.apiWebhookSecret'], SECRET_MASK);
    assert.ok(!JSON.stringify(exported).includes(secret));

    // Import dry-run + import réel préservant le secret existant
    const incoming = {
      ...exported,
      values: { ...exported.values, 'content.appTitle': 'AIM Importé', 'extra.unknown': true },
    };
    const dry = store.importJson(incoming, { dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.deepEqual(dry.unknownKeys, ['extra.unknown']);
    assert.equal(store.get('content.appTitle'), 'Mon AIM');

    const applied = store.importJson(incoming, { dryRun: false });
    assert.equal(applied.ok, true);
    assert.equal(store.get('content.appTitle'), 'AIM Importé');
    assert.equal(store.get('integrations.apiWebhookSecret'), secret);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config-routes : contrôle d’accès admin (loopback + AIM_ADMIN_TOKEN)', async () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    const sendJson = (res, status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const readJsonBody = async (req) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return JSON.parse(raw || '{}');
    };

    // Adresse non-loopback refusée
    assert.equal(checkAdminAccess(makeMockReq({ remoteAddress: '192.168.1.42' })).ok, false);

    // Avec AIM_ADMIN_TOKEN : lecture publique OK, admin refusé sans jeton
    const env = { AIM_ADMIN_TOKEN: 'secret-token-123' };
    const resPub = makeMockRes();
    await handleAppConfigRoute(
      makeMockReq({ method: 'GET', url: '/api/config/public' }),
      resPub,
      new URL('http://127.0.0.1:4100/api/config/public'),
      { configStore: store, sendJson, readJsonBody, env },
    );
    assert.equal(resPub.statusCode, 200);

    const resUnauth = makeMockRes();
    await handleAppConfigRoute(
      makeMockReq({ method: 'GET', url: '/api/config' }),
      resUnauth,
      new URL('http://127.0.0.1:4100/api/config'),
      { configStore: store, sendJson, readJsonBody, env },
    );
    assert.equal(resUnauth.statusCode, 401);

    // Avec jeton valide (X-Admin-Token) : PUT autorisé
    const resPut = makeMockRes();
    await handleAppConfigRoute(
      makeMockReq({
        method: 'PUT',
        url: '/api/config',
        headers: { 'x-admin-token': 'secret-token-123' },
        body: { values: { 'content.idleHeadline': 'En ligne' } },
      }),
      resPut,
      new URL('http://127.0.0.1:4100/api/config'),
      { configStore: store, sendJson, readJsonBody, env },
    );
    assert.equal(resPut.statusCode, 200);
    assert.equal(store.get('content.idleHeadline'), 'En ligne');

    // validateRequestSecurity vérifie aussi PUT
    const secErr = validateRequestSecurity(
      { method: 'PUT', headers: { host: '127.0.0.1:4100', origin: 'https://evil.example', 'content-type': 'application/json' } },
      4100,
    );
    assert.equal(secErr?.status, 403);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config-panel.css : .cfg-body défile sans compresser ni tronquer les sections', () => {
  const css = fs.readFileSync(new URL('../public/config-panel.css', import.meta.url), 'utf8');
  const layoutRule = css.match(/\.cfg-layout\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(layoutRule, /grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  assert.match(layoutRule, /min-height:\s*0/);
  const bodyRule = css.match(/\.cfg-body\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(bodyRule, /overflow-y:\s*auto/);
  assert.match(bodyRule, /display:\s*block/);
  assert.match(bodyRule, /min-height:\s*0/);
  const groupRule = css.match(/\.cfg-group\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(groupRule, /overflow:\s*visible/);
});

test('app-config : paramètres des fiches de modèles IA validés et exposés', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('integrations.modelCatalogEnabled'), true);
    assert.equal(store.get('integrations.modelCatalogUrl'), 'https://openrouter.ai/api/v1/models');
    assert.equal(store.get('integrations.modelCatalogTtlHours'), 24);
    assert.equal(store.get('integrations.modelCardAiEnrich'), true);
    assert.equal(store.get('integrations.modelCardAiProvider'), 'claude');

    const badUrl = store.update({ 'integrations.modelCatalogUrl': 'ftp://bad.example' });
    assert.equal(badUrl.ok, false);

    const badTtl = store.update({ 'integrations.modelCatalogTtlHours': 999 });
    assert.equal(badTtl.ok, false);

    const badProvider = store.update({ 'integrations.modelCardAiProvider': 'inconnu' });
    assert.equal(badProvider.ok, false);

    const pub = store.getPublic();
    assert.equal(pub['integrations.modelCatalogEnabled'], true);
    assert.equal(pub['integrations.modelCardAiEnrich'], true);
    assert.equal('integrations.modelCatalogUrl' in pub, false);
    assert.equal('integrations.modelCardAiProvider' in pub, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : paramètres du bouton Déployer en prod validés et exposés au client', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('content.deployButtonLabel'), 'Déployer en prod');
    assert.equal(store.get('features.showDeployButton'), true);

    const updated = store.update({
      'content.deployButtonLabel': 'Publier prod',
      'features.showDeployButton': false,
    });
    assert.equal(updated.ok, true);

    const pub = store.getPublic();
    assert.equal(pub['content.deployButtonLabel'], 'Publier prod');
    assert.equal(pub['features.showDeployButton'], false);

    const tooLong = store.update({ 'content.deployButtonLabel': 'x'.repeat(45) });
    assert.equal(tooLong.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CONFIG_SCHEMA : tout champ secret est non public et jamais exposé en clair', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    const secretSpecs = CONFIG_SCHEMA.filter((spec) => spec.secret === true);
    assert.ok(secretSpecs.length > 0, 'CONFIG_SCHEMA doit déclarer au moins un champ secret');

    const patch = {};
    const values = [];
    for (const spec of secretSpecs) {
      assert.equal(spec.public, false, `Le champ secret « ${spec.key} » doit avoir public: false`);
      const fake = `secret-invariants-${spec.key.replace(/[^a-z0-9]/gi, '-')}-987654`;
      patch[spec.key] = fake;
      values.push(fake);
    }

    const updated = store.update(patch, { actor: 'test-invariants' });
    assert.equal(updated.ok, true);

    const surfaces = [
      JSON.stringify(store.getPublic()),
      JSON.stringify(store.getAdminPayload()),
      JSON.stringify(store.exportJson()),
      JSON.stringify(updated.diff),
    ];
    for (const value of values) {
      for (const surface of surfaces) {
        assert.ok(!surface.includes(value), 'Aucun secret ne doit apparaître en clair dans les sorties');
      }
    }
    const pub = store.getPublic();
    for (const spec of secretSpecs) {
      assert.equal(spec.key in pub, false, `Le champ secret « ${spec.key} » ne doit pas être dans getPublic()`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config-routes : export, reset, restore et import', async () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });
    const sendJson = (res, status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const readJsonBody = async (req) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return JSON.parse(raw || '{}');
    };
    const env = {};
    const call = async (method, urlPath, body = null) => {
      const res = makeMockRes();
      await handleAppConfigRoute(
        makeMockReq({ method, url: urlPath, body }),
        res,
        new URL(`http://127.0.0.1:4100${urlPath}`),
        { configStore: store, sendJson, readJsonBody, env },
      );
      return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
    };

    const secret = 'route-secret-token-4321';
    const put = await call('PUT', '/api/config', {
      values: {
        'content.appTitle': 'AIM Custom',
        'integrations.apiWebhookSecret': secret,
      },
    });
    assert.equal(put.status, 200);
    const revId = store.getAdminPayload().history[0].id;

    const exp = await call('GET', '/api/config/export');
    assert.equal(exp.status, 200);
    assert.equal(exp.headers['Content-Disposition'], 'attachment; filename="aim-config.json"');
    assert.equal(exp.body.values['content.appTitle'], 'AIM Custom');
    assert.equal(exp.body.values['integrations.apiWebhookSecret'], SECRET_MASK);
    assert.ok(!JSON.stringify(exp.body).includes(secret));

    const reset = await call('POST', '/api/config/reset', { section: 'content' });
    assert.equal(reset.status, 200);
    assert.equal(store.get('content.appTitle'), DEFAULT_CONFIG['content.appTitle']);

    const restoreMissing = await call('POST', '/api/config/restore', { revisionId: 'inexistante' });
    assert.equal(restoreMissing.status, 404);

    const restore = await call('POST', '/api/config/restore', { revisionId: revId });
    assert.equal(restore.status, 200);
    assert.equal(store.get('content.appTitle'), 'AIM Custom');

    const dryImport = await call('POST', '/api/config/import', {
      dryRun: true,
      config: { ...exp.body, values: { ...exp.body.values, 'content.appTitle': 'AIM Importé' } },
    });
    assert.equal(dryImport.status, 200);
    assert.equal(dryImport.body.dryRun, true);
    assert.equal(store.get('content.appTitle'), 'AIM Custom');

    const realImport = await call('POST', '/api/config/import', {
      dryRun: false,
      config: { ...exp.body, values: { ...exp.body.values, 'content.appTitle': 'AIM Importé' } },
    });
    assert.equal(realImport.status, 200);
    assert.equal(store.get('content.appTitle'), 'AIM Importé');
    assert.equal(store.get('integrations.apiWebhookSecret'), secret);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : paramètres mode direct, réparation sur place, limites de diff et cache statut', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('features.defaultBypassPipeline'), true);
    assert.equal(store.getPublic()['features.defaultBypassPipeline'], true);
    assert.equal(store.get('content.bypassPipelineLabel'), 'Mode direct (sans pipeline)');
    assert.equal(store.getPublic()['content.bypassPipelineLabel'], 'Mode direct (sans pipeline)');
    assert.equal(store.get('behavior.keepWorktreeOnRetry'), true);
    assert.equal(store.getPublic()['behavior.keepWorktreeOnRetry'], undefined);
    assert.equal(store.get('behavior.maxRetryAttempts'), 2);
    assert.equal(store.get('behavior.relecturePendantTestsSec'), 20);
    assert.equal(store.get('features.testsInstables'), true);
    assert.equal(store.get('features.essaiApresRelecture'), true);
    assert.equal(store.get('features.retoucheReserves'), true);
    assert.equal(store.get('features.repriseApresQuota'), true);
    assert.equal(store.update({ 'behavior.relecturePendantTestsSec': 999 }).ok, false);
    assert.equal(store.get('behavior.maxChangedLines'), 1200);
    assert.equal(store.get('behavior.maxChangedFiles'), 40);
    assert.equal(store.get('behavior.strictReview'), false);
    assert.equal(store.get('performance.statusCacheSec'), 30);

    const bad = store.update({
      'behavior.maxRetryAttempts': 9,
      'behavior.maxChangedLines': -10,
      'performance.statusCacheSec': 999,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.length, 3);

    const ok = store.update({
      'features.defaultBypassPipeline': false,
      'content.bypassPipelineLabel': 'Correction rapide',
      'behavior.keepWorktreeOnRetry': false,
      'behavior.maxRetryAttempts': 3,
      'behavior.maxChangedLines': 0,
      'behavior.maxChangedFiles': 0,
      'behavior.strictReview': true,
      'performance.statusCacheSec': 45,
    });
    assert.equal(ok.ok, true);
    assert.equal(store.get('features.defaultBypassPipeline'), false);
    assert.equal(store.getPublic()['content.bypassPipelineLabel'], 'Correction rapide');
    assert.equal(store.get('behavior.maxChangedLines'), 0);
    assert.equal(store.get('behavior.maxChangedFiles'), 0);
    assert.equal(store.get('performance.statusCacheSec'), 45);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : réglages UX nouveau projet, options avancées et YunoHost', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('features.showNewProjectButton'), true);
    assert.equal(store.getPublic()['features.showNewProjectButton'], true);
    assert.equal(store.get('content.newProjectButtonLabel'), '+ Nouveau projet');
    assert.equal(store.getPublic()['content.newProjectButtonLabel'], '+ Nouveau projet');
    assert.equal(store.get('features.collapseAdvancedOptions'), true);
    assert.equal(store.getPublic()['features.collapseAdvancedOptions'], true);
    assert.equal(store.get('behavior.yunohostRepoSuffix'), '_ynh');
    assert.equal(store.getPublic()['behavior.yunohostRepoSuffix'], '_ynh');
    assert.equal(store.get('behavior.yunohostDefaultSshHost'), '');
    assert.equal(store.getPublic()['behavior.yunohostDefaultSshHost'], '');

    const bad = store.update({
      'behavior.yunohostRepoSuffix': '',
      'content.newProjectButtonLabel': '',
    });
    assert.equal(bad.ok, false);

    const ok = store.update({
      'features.showNewProjectButton': false,
      'content.newProjectButtonLabel': 'Créer un projet',
      'features.collapseAdvancedOptions': false,
      'behavior.yunohostRepoSuffix': 'YNH',
      'behavior.yunohostDefaultSshHost': 'admin@yunohost.local',
    });
    assert.equal(ok.ok, true);
    assert.equal(store.get('features.showNewProjectButton'), false);
    assert.equal(store.get('content.newProjectButtonLabel'), 'Créer un projet');
    assert.equal(store.get('features.collapseAdvancedOptions'), false);
    assert.equal(store.get('behavior.yunohostRepoSuffix'), 'YNH');
    assert.equal(store.get('behavior.yunohostDefaultSshHost'), 'admin@yunohost.local');
    assert.equal(store.get('integrations.anthropicModelsUrl'), 'https://api.anthropic.com/v1/models?limit=100');
    assert.equal(store.get('integrations.modelsCacheTtlMin'), 5);
    assert.equal(store.getPublic()['integrations.anthropicModelsUrl'], undefined);

    const badUrls = [
      'http://attaquant.exemple/v1/models',
      'https://attaquant.exemple/v1/models',
      'https://api.anthropic.com.attaquant.exemple/v1/models',
      'https://api.anthropic.com:8443/v1/models',
      'http://api.anthropic.com/v1/models',
    ];
    for (const badUrl of badUrls) {
      const imp = store.importJson({ version: 1, values: { 'integrations.anthropicModelsUrl': badUrl } }, { dryRun: false });
      assert.equal(imp.ok, false, `URL non autorisée acceptée : ${badUrl}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : réglages des statistiques de passes par projet', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('features.showProjectPasses'), true);
    assert.equal(store.getPublic()['features.showProjectPasses'], true);
    assert.equal(store.get('content.passesBadgeLabel'), 'passes');
    assert.equal(store.getPublic()['content.passesBadgeLabel'], 'passes');
    assert.equal(store.get('behavior.countInterruptedPasses'), false);
    assert.equal(store.getPublic()['behavior.countInterruptedPasses'], undefined);
    assert.equal(store.get('behavior.passStatsRecentDays'), 7);
    assert.equal(store.getPublic()['behavior.passStatsRecentDays'], undefined);
    assert.equal(store.get('features.showEvolutionChart'), true);
    assert.equal(store.getPublic()['features.showEvolutionChart'], true);
    assert.equal(store.get('behavior.evolutionChartMaxPoints'), 200);
    assert.equal(store.getPublic()['behavior.evolutionChartMaxPoints'], undefined);
    assert.equal(store.get('behavior.keepFullPassHistory'), true);
    assert.equal(store.getPublic()['behavior.keepFullPassHistory'], undefined);

    const bad = store.update({
      'behavior.passStatsRecentDays': 0,
      'behavior.evolutionChartMaxPoints': 5,
      'content.passesBadgeLabel': '',
    });
    assert.equal(bad.ok, false);

    const ok = store.update({
      'features.showProjectPasses': false,
      'features.showEvolutionChart': false,
      'content.passesBadgeLabel': 'cycles',
      'behavior.countInterruptedPasses': true,
      'behavior.passStatsRecentDays': 30,
      'behavior.evolutionChartMaxPoints': 400,
      'behavior.keepFullPassHistory': false,
    });
    assert.equal(ok.ok, true);
    assert.equal(store.get('features.showProjectPasses'), false);
    assert.equal(store.get('features.showEvolutionChart'), false);
    assert.equal(store.get('content.passesBadgeLabel'), 'cycles');
    assert.equal(store.get('behavior.countInterruptedPasses'), true);
    assert.equal(store.get('behavior.passStatsRecentDays'), 30);
    assert.equal(store.get('behavior.evolutionChartMaxPoints'), 400);
    assert.equal(store.get('behavior.keepFullPassHistory'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : paramètres du lien de titre projet et du bouton Voir la carte', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('features.showProjectTitleLink'), true);
    assert.equal(store.getPublic()['features.showProjectTitleLink'], true);
    assert.equal(store.get('content.mapButtonLabel'), 'Voir la carte');
    assert.equal(store.getPublic()['content.mapButtonLabel'], 'Voir la carte');

    const bad = store.update({ 'content.mapButtonLabel': '' });
    assert.equal(bad.ok, false);

    const ok = store.update({
      'features.showProjectTitleLink': false,
      'content.mapButtonLabel': 'Carte',
    });
    assert.equal(ok.ok, true);
    assert.equal(store.get('features.showProjectTitleLink'), false);
    assert.equal(store.get('content.mapButtonLabel'), 'Carte');
    assert.equal(store.getPublic()['features.showProjectTitleLink'], false);
    assert.equal(store.getPublic()['content.mapButtonLabel'], 'Carte');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : paramètres du menu d’actions et de l’ouverture du dossier local', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });

    assert.equal(store.get('features.showOpenFolderButton'), true);
    assert.equal(store.getPublic()['features.showOpenFolderButton'], true);
    assert.equal(store.get('content.openFolderButtonLabel'), 'Ouvrir le dossier');
    assert.equal(store.getPublic()['content.openFolderButtonLabel'], 'Ouvrir le dossier');
    assert.equal(store.get('content.projectActionsMenuLabel'), 'Actions');
    assert.equal(store.getPublic()['content.projectActionsMenuLabel'], 'Actions');

    const bad = store.update({
      'content.openFolderButtonLabel': '',
      'content.projectActionsMenuLabel': 'x'.repeat(30),
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.length, 2);

    const ok = store.update({
      'features.showOpenFolderButton': false,
      'content.openFolderButtonLabel': 'Explorateur',
      'content.projectActionsMenuLabel': 'Options',
    });
    assert.equal(ok.ok, true);
    assert.equal(store.get('features.showOpenFolderButton'), false);
    assert.equal(store.get('content.openFolderButtonLabel'), 'Explorateur');
    assert.equal(store.get('content.projectActionsMenuLabel'), 'Options');
    assert.equal(store.getPublic()['features.showOpenFolderButton'], false);
    assert.equal(store.getPublic()['content.openFolderButtonLabel'], 'Explorateur');
    assert.equal(store.getPublic()['content.projectActionsMenuLabel'], 'Options');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('app-config : présentation des réserves des IA', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });
    const pub = store.getPublic();
    assert.equal(pub['appearance.quotaMetric'], 'ratio');
    assert.equal(pub['appearance.quotaMainWindow'], 'week');
    assert.equal(pub['behavior.quotaPaceMargin'], 10);

    const bad = store.update({
      'appearance.quotaMetric': 'autre',
      'appearance.quotaMainWindow': 'mois',
      'behavior.quotaPaceMargin': 0,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.length, 3);

    const ok = store.update({ 'appearance.quotaMetric': 'gap', 'behavior.quotaPaceMargin': 15 });
    assert.equal(ok.ok, true);
    assert.equal(store.getPublic()['appearance.quotaMetric'], 'gap');
    assert.equal(store.getPublic()['behavior.quotaPaceMargin'], 15);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('réglages de la Cure : valeurs par défaut, bornes et choix validés', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({ configFile: path.join(dir, 'c.json'), historyFile: path.join(dir, 'h.json') });
    assert.equal(store.get('behavior.preuve'), 'souple');
    assert.equal(store.get('behavior.defaultRunMode'), 'entretien');
    assert.equal(store.get('behavior.essaimAgents'), 3);
    assert.equal(store.get('behavior.gardien'), 'cure');
    assert.equal(store.get('behavior.cureMaxTokens'), 6);
    assert.equal(store.get('features.cureReprise'), false);
    assert.equal(store.get('features.issuesDeConfiance'), true);
    assert.equal(store.get('features.isolationGemini'), true);
    const clean = sanitizeStoredConfig({ 'behavior.preuve': 'laxiste', 'behavior.engineConcurrency': 50, 'behavior.cureCorrections': 12 }).values;
    assert.equal(clean['behavior.preuve'], 'souple');
    assert.equal(clean['behavior.engineConcurrency'], 2);
    assert.equal(clean['behavior.cureCorrections'], 12);
    assert.deepEqual([store.get('behavior.cureFilet'), store.get('features.carteTests'), store.get('behavior.examenBugs')], [6, true, 12]);
    assert.equal(sanitizeStoredConfig({ 'behavior.cureFilet': 20 }).values['behavior.cureFilet'], 20);
    assert.equal(store.get('behavior.testBloqueSec'), 120);
    assert.equal(sanitizeStoredConfig({ 'behavior.testBloqueSec': 0 }).values['behavior.testBloqueSec'], 0);
    for (const key of ['features.cure', 'features.epreuve', 'features.tournoi', 'features.contagion', 'features.lecons', 'features.reposSousAgents', 'features.controleAvantPasse', 'features.consigneEvoluee', 'behavior.mutationBudgetSec', 'behavior.mutationMax', 'behavior.cureFilet', 'features.carteTests', 'behavior.examenBugs', 'behavior.testBloqueSec', 'features.reserves', 'features.cureIssues', 'features.securiteDiscrete', 'behavior.cureGraviteMin']) {
      assert.ok(CONFIG_SCHEMA.some((f) => f.key === key && f.secret === false), key);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('une écriture impossible ne fait pas croire que le réglage est enregistré', () => {
  const dir = makeTmpDir();
  try {
    const configFile = path.join(dir, 'c.json');
    const store = createAppConfigStore({ configFile, historyFile: path.join(dir, 'h.json') });
    fs.mkdirSync(configFile);
    assert.throws(() => store.update({ 'behavior.cureCorrections': 12 }));
    assert.notEqual(store.get('behavior.cureCorrections'), 12);
    fs.rmdirSync(configFile);
    assert.equal(store.update({ 'behavior.cureCorrections': 12 }).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).values['behavior.cureCorrections'], 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('réglages de l’écran de lancement : valeurs par défaut et choix validés', () => {
  assert.equal(DEFAULT_CONFIG['appearance.quotaCards'], 'selected');
  assert.equal(DEFAULT_CONFIG['appearance.modelsShown'], 4);
  assert.equal(DEFAULT_CONFIG['features.commandPalette'], true);
  assert.equal(DEFAULT_CONFIG['features.focusRun'], true);
  assert.equal(DEFAULT_CONFIG['features.expandOpenItems'], false);
  const clean = sanitizeStoredConfig({ 'appearance.quotaCards': 'aucune', 'appearance.modelsShown': 99, 'features.focusRun': false }).values;
  assert.equal(clean['appearance.quotaCards'], 'selected');
  assert.equal(clean['appearance.modelsShown'], 4);
  assert.equal(clean['features.focusRun'], false);
});

test('les réglages lus par le programme sont transmis à la page, jamais les secrets', () => {
  const source = fs.readFileSync(new URL('../public/plan.js', import.meta.url), 'utf8');
  const keys = [...new Set(source.match(/(?:features|behavior|appearance)\.[A-Za-z]+/g))];
  assert.ok(keys.length >= 10);
  for (const key of keys) {
    const field = CONFIG_SCHEMA.find((f) => f.key === key);
    assert.ok(field?.public, `${key} doit exister et être public`);
    assert.equal(field.secret, false, key);
  }
});

test('validateFieldValue : un nombre vide, nul, booléen ou en liste est refusé au lieu de valoir 0 ou 1', () => {
  const spec = CONFIG_SCHEMA.find((s) => s.key === 'behavior.cureMaxTokens');
  for (const raw of ['', '  ', null, undefined, false, true, [], [5], {}]) {
    assert.equal(validateFieldValue(spec, raw).ok, false, JSON.stringify(raw));
  }
  assert.deepEqual(validateFieldValue(spec, 0), { ok: true, value: 0 });
  assert.deepEqual(validateFieldValue(spec, '12'), { ok: true, value: 12 });
});

test('attente d’une commande figée : 5 minutes par défaut, 0 pour ne jamais arrêter', () => {
  const spec = CONFIG_SCHEMA.find((s) => s.key === 'behavior.attenteTachesMin');
  assert.equal(spec.default, 5);
  assert.equal(validateFieldValue(spec, 0).ok, true);
  assert.equal(validateFieldValue(spec, 41).ok, false);
});

test('validateFieldValue : validation des URLs (protocole, hôte, port, identifiants et longueur)', () => {
  const protoOnly = { key: 'test.proto', type: 'url', label: 'URL HTTPS', allowedProtocols: ['https:'] };
  assert.equal(validateFieldValue(protoOnly, 'http://exemple.test/hook').ok, false);
  assert.equal(validateFieldValue(protoOnly, 'https://[invalide').ok, false);
  assert.deepEqual(validateFieldValue(protoOnly, 'https://exemple.test/hook'), {
    ok: true,
    value: 'https://exemple.test/hook',
  });

  const hostOnly = { key: 'test.host', type: 'url', label: 'URL hôte', allowedHosts: ['api.exemple.test'] };
  assert.equal(validateFieldValue(hostOnly, 'https://autre.test/v1').ok, false);
  assert.equal(validateFieldValue(hostOnly, 'https://api.exemple.test:8443/v1').ok, false);
  assert.equal(validateFieldValue(hostOnly, 'https://user:pass@api.exemple.test/v1').ok, false);
  assert.equal(validateFieldValue(hostOnly, 'http://api.exemple.test/v1').ok, true);
  assert.equal(validateFieldValue(hostOnly, 'https://API.EXEMPLE.TEST/v1').ok, true);

  const anthropicSpec = CONFIG_SCHEMA.find((s) => s.key === 'integrations.anthropicModelsUrl');
  assert.equal(validateFieldValue(anthropicSpec, 'http://api.anthropic.com').ok, false);
  assert.equal(validateFieldValue(anthropicSpec, 'https://evil.test').ok, false);
  assert.equal(validateFieldValue(anthropicSpec, 'https://api.anthropic.com/v1/models').ok, true);

  const plainUrl = { key: 'test.plain', type: 'url', label: 'URL libre', maxLength: 40 };
  assert.deepEqual(validateFieldValue(plainUrl, ''), { ok: true, value: '' });
  assert.deepEqual(validateFieldValue(plainUrl, null), { ok: true, value: '' });
  assert.equal(validateFieldValue(plainUrl, 'ftp://exemple.test').ok, false);
  assert.equal(validateFieldValue(plainUrl, `https://exemple.test/${'a'.repeat(30)}`).ok, false);
  assert.equal(validateFieldValue(plainUrl, 'https://exemple.test/docs').ok, true);
});

test('config-panel.js : applyPublicConfig gère l’absence de #pools et les valeurs booléennes absentes', () => {
  const source = fs.readFileSync(new URL('../public/config-panel.js', import.meta.url), 'utf8');
  const makeClassList = () => {
    const classes = new Set();
    return {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return classes.has(name);
      },
      contains: (name) => classes.has(name),
    };
  };

  function loadPanel({ withPools }) {
    const listeners = new Map();
    const poolsEl = withPools ? { classList: makeClassList() } : null;
    const styleEl = { id: 'aim-runtime-theme', textContent: '' };
    const windowObj = {
      aimTheme: { apply() {}, applyDefault() {} },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchConfig(detail) {
        for (const fn of listeners.get('aim:config') || []) fn({ detail });
      },
    };
    const documentObj = {
      documentElement: { dataset: {} },
      title: '',
      body: { classList: makeClassList() },
      head: { appendChild() {} },
      getElementById: (id) => (id === 'aim-runtime-theme' ? styleEl : null),
      createElement: () => ({ id: '', textContent: '' }),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const ctx = vm.createContext({
      window: windowObj,
      document: documentObj,
      $: (id) => (id === 'pools' ? poolsEl : null),
      esc: (s) => String(s ?? ''),
      fetch: async () => ({ ok: false, status: 404, text: async () => '{}' }),
      sessionStorage: { getItem: () => null },
      localStorage: { getItem: () => null },
      URL,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Math,
      JSON,
      Set,
      Map,
    });
    vm.runInContext(source, ctx);
    return { windowObj, poolsEl };
  }

  // Sans #pools dans le DOM : un booléen explicite ne doit pas lever d'erreur.
  const withoutPools = loadPanel({ withPools: false });
  assert.doesNotThrow(() => withoutPools.windowObj.dispatchConfig({ 'features.showNativeTerminals': false }));

  // Avec #pools mais valeur absente : la classe ne doit pas être basculée.
  const withPools = loadPanel({ withPools: true });
  withPools.windowObj.dispatchConfig({});
  assert.equal(withPools.poolsEl.classList.contains('hide-native-terminals'), false);

  // Avec #pools et valeur booléenne : la classe suit exactement la valeur.
  withPools.windowObj.dispatchConfig({ 'features.showNativeTerminals': false });
  assert.equal(withPools.poolsEl.classList.contains('hide-native-terminals'), true);
  withPools.windowObj.dispatchConfig({ 'features.showNativeTerminals': true });
  assert.equal(withPools.poolsEl.classList.contains('hide-native-terminals'), false);
});

test('app-config : cache de vérification des mises à jour (/api/tool-update) configuré et lu dynamiquement', () => {
  const dir = makeTmpDir();
  try {
    const store = createAppConfigStore({
      configFile: path.join(dir, 'app-config.json'),
      historyFile: path.join(dir, 'app-config-history.json'),
    });
    assert.equal(store.get('performance.updateCheckCacheMin'), 15);
    assert.equal(store.getPublic()['performance.updateCheckCacheMin'], undefined);

    const bad = store.update({ 'performance.updateCheckCacheMin': -5 });
    assert.equal(bad.ok, false);
    const tooHigh = store.update({ 'performance.updateCheckCacheMin': 2000 });
    assert.equal(tooHigh.ok, false);

    const ok = store.update({ 'performance.updateCheckCacheMin': 0 });
    assert.equal(ok.ok, true);
    assert.equal(store.get('performance.updateCheckCacheMin'), 0);

    const serverSrc = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
    assert.match(serverSrc, /appConfig\.get\('performance\.updateCheckCacheMin'\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('/api/tool-update : un contrôle local intermédiaire ne remet pas à zéro l’horodatage du dernier git fetch', async (t) => {
  const dir = makeTmpDir();
  const savedEnv = {
    AIM_APP_CONFIG_FILE: process.env.AIM_APP_CONFIG_FILE,
    AIM_APP_CONFIG_HISTORY_FILE: process.env.AIM_APP_CONFIG_HISTORY_FILE,
    AIM_PILOT_FILE: process.env.AIM_PILOT_FILE,
    AIM_ADMIN_TOKEN: process.env.AIM_ADMIN_TOKEN,
  };
  process.env.AIM_APP_CONFIG_FILE = path.join(dir, 'app-config.json');
  process.env.AIM_APP_CONFIG_HISTORY_FILE = path.join(dir, 'app-config-history.json');
  process.env.AIM_PILOT_FILE = path.join(dir, 'pilot.json');
  delete process.env.AIM_ADMIN_TOKEN;

  let handler;
  let port = 3456;
  let fetchCount = 0;
  let failFetch = false;
  let now = 1_700_000_000_000;

  const fakeServer = t.mock.method(http, 'createServer', (listener) => {
    handler = listener;
    return { listen: (value) => { port = value; } };
  });
  const fakeExecFile = t.mock.method(childProcess, 'execFile', (cmd, args, _opts, cb) => {
    const callback = typeof _opts === 'function' ? _opts : cb;
    const key = Array.isArray(args) ? args.join(' ') : '';
    if (cmd === 'git') {
      if (key === 'rev-parse --abbrev-ref HEAD') return callback(null, 'main\n', '');
      if (key === 'remote get-url origin') return callback(null, 'https://github.com/znvcx/auto-improve-master.git\n', '');
      if (key === 'fetch origin --quiet') {
        fetchCount += 1;
        if (failFetch) {
          const err = new Error('network error');
          err.code = 1;
          return callback(err, '', 'network error');
        }
        return callback(null, '', '');
      }
      if (key === 'rev-parse --short HEAD') return callback(null, 'abc1234\n', '');
      if (key === 'rev-parse --short origin/main') return callback(null, 'def5678\n', '');
      if (key === 'rev-list --count HEAD..origin/main') return callback(null, '0\n', '');
      if (key === 'rev-list --count origin/main..HEAD') return callback(null, '0\n', '');
      if (key.startsWith('status --porcelain')) return callback(null, '', '');
    }
    return callback(null, '', '');
  });
  syncBuiltinESMExports();
  const fakeNow = t.mock.method(Date, 'now', () => now);

  t.after(() => {
    fakeNow.mock.restore();
    fakeExecFile.mock.restore();
    fakeServer.mock.restore();
    syncBuiltinESMExports();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await import(`../server.mjs?toolUpdateCache=${Math.random()}`);

  const callRoute = (method, urlPath, bodyObj = null) => new Promise((resolve) => {
    const req = Readable.from(bodyObj ? [Buffer.from(JSON.stringify(bodyObj))] : []);
    Object.assign(req, {
      method,
      url: urlPath,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        'content-type': 'application/json',
      },
    });
    const res = new PassThrough();
    res.setHeader = () => {};
    res.writeHead = (status) => { res.statusCode = status; };
    let data = '';
    res.on('data', (chunk) => { data += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data || '{}') }));
    handler(req, res);
  });

  // 12:00 : premier contrôle distant (git fetch attendu)
  const r1 = await callRoute('GET', '/api/tool-update');
  assert.equal(r1.status, 200);
  assert.equal(fetchCount, 1);

  // 12:04 : contrôle local uniquement (cache par défaut = 15 min)
  now += 4 * 60_000;
  const r2 = await callRoute('GET', '/api/tool-update');
  assert.equal(r2.status, 200);
  assert.equal(fetchCount, 1);

  // Réglage du cache à 5 minutes
  const cfg = await callRoute('POST', '/api/config', { 'performance.updateCheckCacheMin': 5 });
  assert.equal(cfg.status, 200);

  // 12:06 : 6 minutes après le contrôle distant de 12:00 (> 5 min), un git fetch est attendu
  now += 2 * 60_000;
  const r3 = await callRoute('GET', '/api/tool-update');
  assert.equal(r3.status, 200);
  assert.equal(fetchCount, 2);

  // 12:12 : si le contrôle distant échoue, lastUpdateCheckAt ne doit pas être actualisé
  now += 6 * 60_000;
  failFetch = true;
  const r4 = await callRoute('GET', '/api/tool-update');
  assert.equal(r4.status, 200);
  assert.ok(r4.json.error);
  assert.equal(fetchCount, 3);

  // 12:13 : 7 minutes après 12:06 (> 5 min), le contrôle distant doit être retenté
  now += 1 * 60_000;
  failFetch = false;
  const r5 = await callRoute('GET', '/api/tool-update');
  assert.equal(r5.status, 200);
  assert.equal(fetchCount, 4);
});
