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
import { runInNewContext } from 'node:vm';

test('POST /api/idea crée une issue à partir du texte seul', async (t) => {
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
  // Le réglage « garder le PC éveillé » de ce poste lancerait un processus de plus.
  const lireFichier = fs.promises.readFile;
  t.mock.method(fs.promises, 'readFile', (fichier, ...args) => fichier === path.join(racine, '.auto-improve', 'pilot.json')
    ? Promise.resolve('{"keepAwake":false}')
    : lireFichier(fichier, ...args));
  t.mock.method(fs, 'readFileSync', (fichier, ...args) => fichier === fichierProjets
    ? JSON.stringify([{ id: 'test', path: projet }])
    : readFileSync(fichier, ...args));
  let traiter;
  let port;
  t.mock.method(http, 'createServer', (listener) => {
    traiter = listener;
    return { listen: (valeur) => { port = valeur; } };
  });
  const urlIssue = 'https://github.com/test/projet/issues/22';
  let erreurGitHub;
  const gh = t.mock.method(childProcess, 'execFile', (commande, args, options, callback) => {
    assert.equal(commande, 'gh');
    assert.equal(options.cwd, projet);
    if (args[0] === 'issue' && erreurGitHub) callback(new Error(erreurGitHub), '', erreurGitHub);
    else callback(null, args[0] === 'issue' ? urlIssue + '\n' : '');
  });
  const titreIA = 'Rendre le bouton lisible sur mobile';
  let sortie = { type: 'result', subtype: 'success', result: titreIA };
  let codeSortie = 0;
  let consigne;
  let processusArrete;
  const moteur = t.mock.method(childProcess, 'spawn', () => {
    const enfant = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill: (signal) => { processusArrete = signal; },
    });
    consigne = '';
    enfant.stdin.on('data', (chunk) => { consigne += chunk; });
    enfant.stdin.on('finish', () => {
      if (codeSortie === null) return t.mock.timers.tick(15_000);
      if (codeSortie === 'absent') return enfant.emit('error', new Error('CLI introuvable'));
      enfant.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Brouillon' }] } }) + '\n');
      enfant.stdout.write(JSON.stringify(sortie) + '\n');
      enfant.emit('close', codeSortie);
    });
    return enfant;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await import('../server.mjs');

  function envoyer(body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST',
      url: '/api/idea',
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        'content-type': 'application/json',
      },
    });
    return new Promise((resolve) => {
      let status;
      traiter(req, {
        writeHead: (code) => { status = code; },
        end: (data) => resolve({ status, data: JSON.parse(data) }),
      });
    });
  }

  const texte = '  \nSur mobile le bouton est illisible.\n\n- **Écran** de 320 px  ';
  const corps = { projectId: 'test', text: texte, provider: 'claude', model: 'haiku' };
  const reponse = await envoyer(corps);
  assert.deepEqual(reponse, { status: 200, data: { ok: true, url: urlIssue } });
  assert.equal(moteur.mock.callCount(), 1);
  const [commande, argumentsMoteur, optionsMoteur] = moteur.mock.calls[0].arguments;
  assert.equal(commande, 'claude');
  assert.ok(argumentsMoteur.includes('haiku'));
  assert.notEqual(optionsMoteur.cwd, projet);
  assert.ok(['--bare', '--strict-mcp-config'].every((option) => argumentsMoteur.includes(option)));
  assert.equal(argumentsMoteur[argumentsMoteur.indexOf('--tools') + 1], '');
  assert.deepEqual(JSON.parse(consigne), { idée: texte });
  const creations = () => gh.mock.calls.map(({ arguments: [, args] }) => args).filter((args) => args[0] === 'issue');
  assert.deepEqual(creations(), [
    ['issue', 'create', `--title=${titreIA}`, `--body=${texte}`, '--label=source:auto-improve'],
  ]);

  const titreRepli = 'Sur mobile le bouton est illisible.';
  for (const [code, resultat] of [
    [1, { type: 'result', is_error: true, result: 'Quota épuisé' }],
    ['absent', null],
    [0, { type: 'result', subtype: 'success', result: 'Deux\nlignes' }],
    [0, { type: 'result', subtype: 'success', result: 'Titre\tavec contrôle' }],
    [0, { type: 'result', subtype: 'success', result: '' }],
  ]) {
    codeSortie = code;
    sortie = resultat;
    assert.equal((await envoyer(corps)).status, 200);
    assert.equal(creations().at(-1)[2], `--title=${titreRepli}`);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  codeSortie = null;
  assert.equal((await envoyer(corps)).status, 200);
  assert.equal(processusArrete, 'SIGKILL');
  assert.equal(creations().at(-1)[2], `--title=${titreRepli}`);
  t.mock.timers.reset();

  codeSortie = 0;
  sortie = { type: 'result', subtype: 'success', result: 'é'.repeat(201) };
  assert.equal((await envoyer({ ...corps, model: undefined })).status, 200);
  assert.ok(moteur.mock.calls.at(-1).arguments[1].includes('sonnet'));
  assert.equal(creations().at(-1)[2], `--title=${'é'.repeat(200)}`);

  const nombreMoteurs = moteur.mock.callCount();
  for (const provider of ['codex', 'agy', 'inconnu', undefined]) {
    assert.equal((await envoyer({ ...corps, provider })).status, 200);
    assert.equal(creations().at(-1)[2], `--title=${titreRepli}`);
  }
  const contenuLong = 'a'.repeat(4000);
  assert.equal((await envoyer({ ...corps, text: contenuLong, provider: 'codex' })).status, 200);
  assert.deepEqual(creations().at(-1).slice(2, 4), [`--title=${'a'.repeat(200)}`, `--body=${contenuLong}`]);
  assert.equal((await envoyer({ projectId: 'test', title: ' Ancien   titre ', details: ' Corps ' })).status, 200);
  assert.deepEqual(creations().at(-1).slice(2), ['--title=Ancien titre', '--body=Corps', '--label=source:auto-improve']);

  const nombreAppelsGitHub = gh.mock.callCount();
  for (const text of ['', '   ', null, 123, 'a\0b', 'a'.repeat(4001)]) {
    assert.equal((await envoyer({ ...corps, text, title: 'Ancien titre' })).status, 400);
  }
  assert.equal((await envoyer({ ...corps, projectId: 'inconnu' })).status, 404);
  assert.equal(gh.mock.callCount(), nombreAppelsGitHub);
  assert.equal(moteur.mock.callCount(), nombreMoteurs);

  erreurGitHub = 'GitHub indisponible';
  const nombreCreations = creations().length;
  assert.deepEqual(await envoyer({ ...corps, provider: 'agy' }), { status: 500, data: { error: erreurGitHub } });
  assert.equal(creations().length, nombreCreations + 1);
});

test('La modale garde le brouillon en cas d’échec et bloque le double envoi', async (t) => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const formulaire = html.match(/<form id="idea-form"[^>]*>([\s\S]*?)<\/form>/)[1];
  assert.equal(formulaire.match(/<(textarea|input|select)\b/g).length, 1);
  assert.match(formulaire, /<label for="idea-text">/);
  assert.match(formulaire, /<textarea id="idea-text"[^>]*maxlength="4000" required>/);

  function element() {
    const evenements = new Map();
    let enfant;
    return {
      addEventListener: (type, handler) => evenements.set(type, handler),
      emettre: (type, evenement) => evenements.get(type)(evenement),
      querySelector: () => enfant ??= element(),
      querySelectorAll: () => [],
    };
  }
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  const modale = $('idea-modal');
  const fermer = modale.querySelector();
  modale.showModal = () => { modale.open = true; };
  modale.close = () => { modale.open = false; };
  const texte = $('idea-text');
  texte.focus = t.mock.fn();
  const form = $('idea-form');
  form.reset = () => { texte.value = ''; };
  let repondre;
  const envoyer = t.mock.fn(() => new Promise((resolve) => { repondre = resolve; }));
  const rafraichir = t.mock.fn();
  const action = { preventDefault() {} };
  const code = fs.readFileSync(new URL('../public/features.js', import.meta.url), 'utf8');
  runInNewContext(code + '\nopenIdeaModal("test");', {
    $, poolsEl: element(), pickerEl: element(), pool: 'claude', currentModel: () => 'haiku',
    projectsData: [{ id: 'test', name: 'Projet' }],
    postJson: envoyer, refreshStatus: rafraichir, setInterval: () => {},
    fetch: async () => ({ ok: false }),
    withButtonLoading: async (bouton, _libelle, fn) => {
      bouton.disabled = true;
      try { return await fn(); } finally { bouton.disabled = false; }
    },
  });
  assert.equal(modale.open, true);
  assert.equal(texte.focus.mock.callCount(), 1);
  texte.value = 'Mon brouillon';
  const envoi = form.emettre('submit', action);
  const bouton = $('idea-submit');
  assert.equal(bouton.disabled, true);
  await form.emettre('submit', action);
  fermer.emettre('click');
  modale.emettre('click', { target: modale });
  const echap = { preventDefault: t.mock.fn() };
  modale.emettre('cancel', echap);
  assert.equal(echap.preventDefault.mock.callCount(), 1);
  assert.equal(modale.open, true);
  assert.equal(envoyer.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(envoyer.mock.calls[0].arguments)), [
    '/api/idea', { projectId: 'test', text: 'Mon brouillon', provider: 'claude', model: 'haiku' },
  ]);

  repondre({ ok: false, data: { error: 'GitHub indisponible' } });
  await envoi;
  assert.equal($('idea-feedback').textContent, 'GitHub indisponible');
  assert.equal(modale.open, true);
  assert.equal(texte.value, 'Mon brouillon');
  assert.equal(bouton.disabled, false);

  const nouvelEnvoi = form.emettre('submit', action);
  repondre({ ok: true });
  await nouvelEnvoi;
  assert.equal(modale.open, false);
  assert.equal(texte.value, '');
  assert.equal(rafraichir.mock.callCount(), 1);
});
