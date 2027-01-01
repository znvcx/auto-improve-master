import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { demoEnv, findBrowser, openBrowser, parseSteps, startDemo } from '../lib/capture.mjs';
import {
  buildSite, fillText, fillWork, workStats, loadVitrine, normalizeVitrine, previewResponse, publishVitrine, remoteCommand, renderPage,
  resolvePending, saveUpload, savePending, pendingImage, saveVitrine, slugId, suggestText, vitrineStatus,
} from '../lib/vitrine.mjs';
import { handleVitrineRoute } from '../lib/vitrine-routes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const item = (extra = {}) => ({ id: 'app', name: 'Mon app', url: 'https://app.example/', text: 'Une app.', ...extra });
const runCtx = (logs = []) => ({ appendLog: (_id, t) => logs.push(t), setActiveChild: () => {}, shouldStop: () => false });

function setup(t, config = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-vitrine-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'site');
  const file = path.join(base, 'vitrine.json');
  const saved = saveVitrine(file, { items: [item()], ...config, site: { title: 'Chez moi', dir, ...config.site } });
  const shots = path.join(dir, 'assets', 'shots');
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, 'app.webp'), 'ancienne');
  return { base, dir, file, shots, pendingDir: path.join(base, 'pending'), backupDir: path.join(base, 'avant'), config: saved };
}

test('parseSteps : verbes, format visé, champ = valeur et erreurs situées', () => {
  const steps = parseSteps('# commentaire\n\nécrire E-mail = a = b\ntéléphone: défiler 300\ncliquer Se connecter');
  assert.deepEqual(steps.map((s) => [s.verb, s.arg, s.value, s.only]), [
    ['type', 'E-mail', 'a = b', null],
    ['scroll', '300', undefined, 'phone'],
    ['click', 'Se connecter', undefined, null],
  ]);
  assert.throws(() => parseSteps('cliquer OK\ndanser'), /ligne 2 : « danser » inconnu/);
  assert.throws(() => parseSteps('écrire E-mail'), /ligne 1/);
  assert.throws(() => parseSteps('cliquer'), /il manque la suite/);
});

test('demoEnv : ni port ni clés d’AIM, mais le port de l’adresse photographiée', () => {
  const env = demoEnv('http://127.0.0.1:3301/', { PATH: 'x', PORT: '4100', ANTHROPIC_API_KEY: 'k', GH_TOKEN: 't', AIM_ADMIN_TOKEN: 'a' });
  assert.deepEqual(env, { PATH: 'x', PORT: '3301' });
});

test('findBrowser : un chemin réglé mais absent n’est pas remplacé en silence', () => {
  assert.equal(findBrowser('/nulle/part'), null);
  assert.equal(findBrowser('', { platform: 'linux', env: { PATH: '/a:/b' }, exists: (p) => p === '/b/chromium' }), '/b/chromium');
});

test('startDemo refuse une adresse déjà occupée et signale une commande qui s’arrête', async (t) => {
  const server = http.createServer((_q, r) => r.end('ok'));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  await assert.rejects(startDemo({ command: 'node -v', cwd: ROOT, url }), /répond déjà/);
  await new Promise((r) => { server.close(r); });
  await assert.rejects(startDemo({ command: 'node -e "process.exit(3)"', cwd: ROOT, url, timeoutMs: 15_000 }), /s’est arrêtée \(code 3\)/);
});

test('normalizeVitrine refuse ce qui rendrait la page ou l’envoi dangereux', () => {
  const bad = (raw, re) => assert.throws(() => normalizeVitrine(raw), re);
  bad({ items: [item({ url: 'javascript:alert(1)' })] }, /http et https/);
  bad({ items: [item({ id: '../x' })] }, /identifiant invalide/);
  bad({ items: [item({ id: 'accueil' })] }, /identifiant invalide/);
  bad({ items: [item(), item()] }, /déjà utilisé/);
  bad({ items: [item({ capture: { steps: 'danser' } })] }, /Mon app : Étape/);
  for (const sshPath of ['/', '/var', '/var/www/a b', '/var/www/$(id)', '/var/../etc', '/var/www/..', 'www', '~']) {
    bad({ publish: { type: 'ssh', sshHost: 'srv', sshPath } }, /dossier du serveur invalide/);
  }
  bad({ publish: { type: 'ssh', sshHost: '-oProxyCommand=x', sshPath: '/var/www/site' } }, /serveur SSH invalide/);
  for (const sshPath of ['/var/www/site', '~/www', '/srv/my_webapp/www/']) {
    assert.equal(normalizeVitrine({ publish: { type: 'ssh', sshHost: 'moi@srv.example', sshPath } }).publish.sshPath, sshPath);
  }
});

test('fillText : les nombres suivent le contenu', () => {
  const items = [{ openSource: true }, { openSource: false }];
  assert.equal(fillText('{nombre} projets, dont {libres} libre.', items), 'Deux projets, dont un libre.');
  assert.equal(fillText('{nombre} projects.', items, 'en'), '2 projects.');
});

test('coulisses : les chiffres d’AIM, ou rien', () => {
  assert.equal(fillWork('Soigné. {passes} passages, {ameliorations} retenus.', { passes: 1234, commits: 56 }).replace(/\s/g, ' '), 'Soigné. 1 234 passages, 56 retenus.');
  assert.equal(fillWork('Soigné. {passes} passages.', undefined), 'Soigné.');
  assert.equal(fillWork('{passes} passages.', { passes: 0, commits: 0 }), '');
});

test('coulisses : les passes de Cure comptent dans les chiffres de la page', (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.base, '.auto-improve'), { recursive: true });
  const history = ['secu', 'cure-audit', 'cure-c1', 'issue-2'].map((id) => ({ id, date: '2026-12-01T10:00:00.000Z', outcome: 'commit' }));
  const config = normalizeVitrine({ items: [item({ projectId: 'p' })] });
  for (const state of [{ history }, { history, stats: { totalPasses: 4, commits: 4, catalogPasses: 1, curePasses: 2, issuePasses: 1 } }]) {
    fs.writeFileSync(path.join(s.base, '.auto-improve', 'state.json'), JSON.stringify(state));
    assert.deepEqual(workStats(config, [{ id: 'p', path: s.base }]), { app: { passes: 4, commits: 4 } });
  }
});

test('coulisses : lues dans l’état du projet, échappées, additionnées sur l’accueil', (t) => {
  const s = setup(t);
  const dir = path.join(s.base, 'projet');
  fs.mkdirSync(path.join(dir, '.auto-improve'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.auto-improve', 'state.json'), JSON.stringify({ stats: { totalPasses: 7, commits: 3 } }));
  const config = normalizeVitrine({ site: { about: 'Total {passes}.', workLine: '{passes} et {ameliorations}' }, items: [item({ projectId: 'p', details: 'Un.\n\n<i>Deux' }), item({ id: 'autre' })] });
  const stats = workStats(config, [{ id: 'p', path: dir }]);
  assert.deepEqual(stats, { app: { passes: 7, commits: 3 } });
  const html = renderPage(config, config.items, (n) => `assets/${n}`, stats);
  assert.match(html, /<p class="work">7 et 3<\/p>/);
  assert.equal(html.match(/class="work"/g).length, 1, 'sans chiffres, pas de signature');
  assert.match(html, /<p>Un\.<\/p>\s*<p>&lt;i&gt;Deux<\/p>/);
  assert.equal(html.match(/class="details"/g).length, 1);
  assert.match(html, /<p>Total 7\.<\/p>/);
});

test('assets/suivi.js est chargé avant </head> et part avec la page', async (t) => {
  const s = setup(t);
  const build = () => buildSite({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir });
  assert.doesNotMatch((await build()).html, /suivi\.js/);
  fs.writeFileSync(path.join(s.dir, 'assets', 'suivi.js'), '/* suivi */');
  const built = await build();
  assert.match(built.html, /<script src="assets\/suivi\.js\?v=[0-9a-f]{10}" async><\/script>\s*<\/head>/);
  assert.ok(built.files.includes('assets/suivi.js'));
});

test('slugId évite les doublons et l’ancre de l’accueil', () => {
  assert.equal(slugId('Élan & Cie', []), 'elan-cie');
  assert.equal(slugId('App', ['app', 'app-2']), 'app-3');
  assert.notEqual(slugId('Accueil', []), 'accueil');
});

test('renderPage échappe tout le contenu saisi', () => {
  const config = normalizeVitrine({ site: { title: '<b>x</b>' }, items: [item({ name: '"><script>', text: '<img onerror=1>' })] });
  const html = renderPage(config, config.items, (n) => `assets/${n}`);
  assert.ok(!html.includes('<img onerror') && !html.includes('"><script>') && !html.includes('<b>x'));
});

// Les calculs de la scène tiennent dans la première partie de stage.js : on les évalue sans navigateur.
function stageMath() {
  const source = fs.readFileSync(path.join(ROOT, 'templates', 'vitrine', 'stage.js'), 'utf8');
  const start = source.indexOf("'use strict';");
  const end = source.indexOf('/* ---------- Scène ---------- */');
  assert.ok(start > 0 && end > start, 'repères de stage.js introuvables');
  return vm.runInNewContext(`(() => { ${source.slice(start, end)} return { clamp, mix, smooth, computeWallLayout, walk, besideText, createWheelFilter }; })()`);
}

test('scène : stage.js est un script classique, lisible depuis le disque', () => {
  const source = fs.readFileSync(path.join(ROOT, 'templates', 'vitrine', 'stage.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(source));
});

test('scène : le mur donne une place à chaque projet, à plat sur téléphone', () => {
  const { computeWallLayout } = stageMath();
  const desktop = { count: 9, vw: 1440, vh: 900, screenWidth: 792, cy: 346, headHeight: 110, narrow: false };
  for (const bad of [{ count: 0 }, { vw: 0 }, { vh: 0 }, { screenWidth: 0 }]) assert.equal(computeWallLayout({ ...desktop, ...bad }).length, 0);
  const wall = computeWallLayout(desktop);
  assert.equal(wall.length, 9);
  assert.ok(wall.every((p) => p.s > 0 && Number.isFinite(p.x) && Number.isFinite(p.y)));
  const phone = computeWallLayout({ count: 9, vw: 390, vh: 844, screenWidth: 335, cy: 250, headHeight: 120, narrow: true });
  assert.ok(phone.length === 9 && phone.every((p) => p.ry === 0 && p.z === 0));
});

test('scène : l’écran regardé est au centre, ses voisins sont symétriques', () => {
  const { walk } = stageMath();
  assert.deepEqual({ ...walk(0, 800, false) }, { x: 0, y: 0, s: 1, ry: 0, z: 0 });
  const [right, left] = [walk(1, 800, false), walk(-1, 800, false)];
  assert.ok(right.x > 0 && right.x === -left.x && right.ry === -left.ry && right.z === left.z);
});

test('scène : l’écran regardé tient à droite du texte, sans le toucher', () => {
  const { besideText } = stageMath();
  for (const [vw, vh, screenWidth] of [[1024, 768, 676], [1280, 680, 544], [1440, 900, 792], [1920, 1080, 950], [2560, 1440, 1267]]) {
    const text = { right: Math.max(vw * .05, (vw - 1248) / 2) + Math.min(496, Math.max(384, vw * .33)), top: 74, height: vh - 144 };
    const { dx, s } = besideText({ vw, screenWidth, cy: vh * .385, beside: true, text });
    assert.ok(vw / 2 + dx - screenWidth * s / 2 > text.right && vw / 2 + dx + screenWidth * s * .6 < vw, `${vw} px`);
  }
  assert.equal(besideText({ vw: 390, screenWidth: 335, cy: 280, beside: false, text: {} }).dx, 0);
});

test('scène : un geste de molette avance d’un seul projet, sans suivre l’élan', () => {
  const step = stageMath().createWheelFilter();
  const moves = [[120, 1000], [100, 1100], [45, 1600], [30, 1700], [-60, 1900], [2, 3000]].map(([d, t]) => step(0, d, t));
  assert.deepEqual(moves, [1, 0, 0, 0, -1, 0]);
});

test('buildSite : seuls les projets visibles avec capture, et jamais une page étrangère sans accord', async (t) => {
  const s = setup(t, { items: [item(), item({ id: 'cache', visible: false }), item({ id: 'sans-image' })] });
  const built = await buildSite({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir });
  assert.equal(built.count, 1);
  assert.equal(built.files.at(-1), 'index.html');
  assert.match(built.html, /id="app"/);
  assert.doesNotMatch(built.html, /id="cache"|id="sans-image"/);
  // Refaire une page d'AIM ne demande rien.
  await buildSite({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir });

  fs.writeFileSync(path.join(s.dir, 'index.html'), '<h1>À moi</h1>');
  await assert.rejects(buildSite({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir }), /ne vient pas d’AIM/);
  assert.equal(fs.readFileSync(path.join(s.dir, 'index.html'), 'utf8'), '<h1>À moi</h1>');
  s.config.site.adopt = true;
  fs.writeFileSync(path.join(s.dir, 'assets', 'og.jpg'), 'mon image');
  await buildSite({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir });
  assert.equal(fs.readFileSync(path.join(s.backupDir, 'og.jpg'), 'utf8'), 'mon image');
  assert.equal(fs.readFileSync(path.join(s.backupDir, 'index.html'), 'utf8'), '<h1>À moi</h1>');
});

test('une nouvelle capture ne remplace l’ancienne qu’avec ton accord', (t) => {
  const s = setup(t);
  const read = () => fs.readFileSync(path.join(s.shots, 'app.webp'), 'utf8');
  savePending(s.pendingDir, 'app', { desk: 'nouvelle', sha: 'a'.repeat(40) });
  assert.equal(read(), 'ancienne');
  resolvePending(s.file, s.pendingDir, 'app', false);
  assert.equal(read(), 'ancienne');
  assert.equal(loadVitrine(s.file).items[0].capture.sha, 'a'.repeat(40));
  assert.throws(() => resolvePending(s.file, s.pendingDir, 'app', true), /n’attend plus/);
  savePending(s.pendingDir, 'app', { desk: 'nouvelle', sha: 'b'.repeat(40) });
  resolvePending(s.file, s.pendingDir, 'app', true);
  assert.equal(read(), 'nouvelle');
});

test('saveUpload refuse un fichier qui n’est pas une image WebP', async (t) => {
  const s = setup(t);
  await assert.rejects(saveUpload({ pendingDir: s.pendingDir, item: s.config.items[0], desk: Buffer.from('<svg>').toString('base64') }), /image illisible/);
});

test('l’aperçu ne sert que les fichiers de la page', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.base, 'secret.txt'), 'non');
  const page = previewResponse(ROOT, s.config, '/vitrine/');
  assert.match(page.headers['Content-Security-Policy'], /script-src 'self';/);
  assert.doesNotMatch(page.body.toString(), /<script(?![^>]*\bsrc=)/, 'aucun script en ligne');
  assert.ok(previewResponse(ROOT, s.config, '/vitrine/assets/shots/app.webp'));
  for (const p of ['/vitrine/assets/../../secret.txt', '/vitrine/assets/%2e%2e/%2e%2e/secret.txt', '/vitrine/assets/shots/..%5c..%5csecret.txt', '/vitrine/vitrine.json']) {
    assert.equal(previewResponse(ROOT, s.config, p), null, p);
  }
});

test('vitrineStatus compte les commits depuis la dernière capture et liste les projets absents', async (t) => {
  const s = setup(t);
  const repo = path.join(s.base, 'repo');
  git(s.base, 'init', '-q', '-b', 'main', repo);
  const commit = (m) => git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', m);
  commit('un');
  s.config.items[0].projectId = 'app';
  s.config.items[0].capture.sha = git(repo, 'rev-parse', 'HEAD');
  commit('deux');
  const st = await vitrineStatus({ config: s.config, projects: [{ id: 'app', path: repo }, { id: 'autre', name: 'Autre', path: repo }], pendingDir: s.pendingDir });
  assert.equal(st.items[0].commits, 1);
  assert.deepEqual(st.available.map((p) => p.id), ['autre']);
});

test('publier par git : seuls les fichiers de la page partent', async (t) => {
  const s = setup(t, { publish: { type: 'git', branch: 'main' } });
  const remote = path.join(s.base, 'remote.git');
  git(s.base, 'init', '-q', '--bare', '-b', 'main', remote);
  git(s.dir, 'init', '-q', '-b', 'main');
  git(s.dir, 'config', 'user.name', 'T');
  git(s.dir, 'config', 'user.email', 't@example.com');
  git(s.dir, 'remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(s.dir, 'brouillon.txt'), 'pas prêt');
  git(s.dir, 'add', 'brouillon.txt');
  const publish = () => publishVitrine({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir, stepId: 'x', ctx: runCtx() });
  assert.equal((await publish()).outcome, 'terminé');
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n');
  assert.ok(files.includes('index.html') && files.includes('assets/shots/app.webp'));
  assert.ok(!files.includes('brouillon.txt'));
  assert.equal((await publish()).outcome, 'terminé', 'republier sans changement ne plante pas');
});

test('publier par commande : un échec est annoncé, et la page publique est relue', async (t) => {
  const s = setup(t, { publish: { type: 'command', command: 'node -e "process.exit(2)"' } });
  const run = () => publishVitrine({ toolRoot: ROOT, config: s.config, backupDir: s.backupDir, stepId: 'x', ctx: runCtx() });
  assert.deepEqual(await run(), { outcome: 'échec', detail: 'la commande d’envoi a échoué (code 2)' });

  const server = http.createServer((_q, r) => r.end(fs.readFileSync(path.join(s.dir, 'index.html'))));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());
  s.config.publish.command = 'node -e ""';
  s.config.site.url = `http://127.0.0.1:${server.address().port}/`;
  assert.match((await run()).detail, /^En ligne/);
});

test('remoteCommand n’efface rien et ne vise que les fichiers de la page', () => {
  const cmd = remoteCommand({ sshPath: '/var/www/site/', sudo: true }, ['assets/style.css', 'index.html']);
  assert.doesNotMatch(cmd, /\brm\b|-R\b/);
  assert.match(cmd, /^sudo -n test -d \/var\/www\/site && sudo -n tar -C \/var\/www\/site /);
  assert.match(cmd, /chown --reference=\/var\/www\/site /);
  assert.doesNotMatch(remoteCommand({ sshPath: '~/www' }, ['index.html']), /sudo|chown/);
});

test('suggestText ne garde que le texte balisé', async () => {
  const config = normalizeVitrine({ items: [item()] });
  const ask = (answer) => suggestText({ project: { path: ROOT }, item: item(), config, run: async () => answer });
  assert.equal(await ask('Je lis le README.\n<texte>Range tes\nphotos.</texte>'), 'Range tes photos.');
  await assert.rejects(ask('Je ne sais pas.'), /exploitable/);
});

test('capture réelle dans un navigateur', { skip: findBrowser() ? false : 'aucun navigateur sur ce poste' }, async (t) => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html; charset=utf-8');
    r.end(q.url.startsWith('/ok') ? '<h1>Bienvenue</h1>' : '<a href="/non">Entrer</a><form action="/ok"><label>E-mail <input name="m" required></label><button>Entrer</button></form>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await openBrowser({ browserPath: findBrowser(), settleMs: 0 });
  try {
    const steps = parseSteps('écrire E-mail = moi\ncliquer Entrer\nattendre Bienvenue');
    const image = await browser.shoot({ url, steps });
    assert.equal(image.toString('latin1', 8, 12), 'WEBP');
    assert.equal((await browser.light(image, '#336699')).toString('latin1', 1, 4), 'PNG');
  } finally {
    await browser.close();
  }
});

test('une nouvelle capture sans téléphone retire l’ancienne version téléphone', (t) => {
  const s = setup(t);
  const phone = path.join(s.shots, 'app-m.webp');
  fs.writeFileSync(phone, 'ancien téléphone');
  savePending(s.pendingDir, 'app', { desk: 'nouvelle', sha: 'c'.repeat(40) });
  resolvePending(s.file, s.pendingDir, 'app', true);
  assert.equal(fs.existsSync(phone), false);
});

test('savePending préserve l’ancienne capture en attente si l’écriture échoue', (t) => {
  const s = setup(t);
  savePending(s.pendingDir, 'app', { desk: 'attente-1', phone: 'tel-1', light: 'lum-1', sha: 'a'.repeat(40) });
  assert.throws(() => savePending(s.pendingDir, 'app', { desk: 'attente-2', phone: 12345, sha: 'b'.repeat(40) }));

  assert.equal(fs.readFileSync(pendingImage(s.pendingDir, 'app', '.webp'), 'utf8'), 'attente-1');
  assert.equal(fs.readFileSync(pendingImage(s.pendingDir, 'app', '-m.webp'), 'utf8'), 'tel-1');
  assert.equal(fs.readFileSync(pendingImage(s.pendingDir, 'app', '-light.png'), 'utf8'), 'lum-1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.pendingDir, 'app.json'), 'utf8')).sha, 'a'.repeat(40));
  assert.equal(fs.readdirSync(s.pendingDir).length, 4);

  // Une nouvelle écriture valide sans téléphone ni lumière nettoie bien les anciens fichiers inutilisés.
  savePending(s.pendingDir, 'app', { desk: 'attente-2', sha: 'b'.repeat(40) });
  assert.equal(fs.readFileSync(pendingImage(s.pendingDir, 'app', '.webp'), 'utf8'), 'attente-2');
  assert.equal(pendingImage(s.pendingDir, 'app', '-m.webp'), null);
  assert.equal(pendingImage(s.pendingDir, 'app', '-light.png'), null);
  assert.equal(fs.readdirSync(s.pendingDir).length, 2);
  resolvePending(s.file, s.pendingDir, 'app', true);
  assert.equal(fs.readFileSync(path.join(s.shots, 'app.webp'), 'utf8'), 'attente-2');
  assert.deepEqual(fs.readdirSync(s.pendingDir), []);
});

test('savePending préserve A si le remplacement par B échoue pendant les renommages', (t) => {
  const s = setup(t);
  savePending(s.pendingDir, 'app', { desk: 'attente-1', phone: 'tel-1', light: 'lum-1', sha: 'a'.repeat(40) });

  const origRename = fs.renameSync;
  let renames = 0;
  fs.renameSync = (from, to) => {
    renames++;
    if (renames === 2 || String(to).endsWith('.json')) throw new Error('panne disque');
    return origRename(from, to);
  };
  try {
    assert.throws(() => savePending(s.pendingDir, 'app', { desk: 'attente-2', phone: 'tel-2', light: 'lum-2', sha: 'b'.repeat(40) }), /panne disque/);
  } finally {
    fs.renameSync = origRename;
  }

  resolvePending(s.file, s.pendingDir, 'app', true);
  assert.equal(fs.readFileSync(path.join(s.shots, 'app.webp'), 'utf8'), 'attente-1');
  assert.equal(fs.readFileSync(path.join(s.shots, 'app-m.webp'), 'utf8'), 'tel-1');
  assert.equal(fs.readFileSync(path.join(s.shots, 'app-light.png'), 'utf8'), 'lum-1');
  assert.equal(loadVitrine(s.file).items[0].capture.sha, 'a'.repeat(40));
});

test('GET /api/vitrine/pending/app-m.webp sert la capture bureau d’un projet app-m seul', async (t) => {
  const s = setup(t, { items: [item({ id: 'app-m' })] });
  savePending(s.pendingDir, 'app-m', { desk: 'bureau-app-m', sha: 'd'.repeat(40) });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await handleVitrineRoute(req, res, url, {
      toolRoot: ROOT,
      file: s.file,
      dataDir: s.base,
      getConfig: () => true,
      getProjects: () => [],
      readJsonBody: async () => ({}),
      sendJson: (r, status, data) => {
        r.writeHead(status, { 'Content-Type': 'application/json' });
        r.end(JSON.stringify(data));
      },
      isBusy: () => false,
      launch: () => {},
    });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/vitrine/pending/app-m.webp`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'bureau-app-m');
});

test('l’aperçu en attente distingue la capture bureau de app-m et la capture mobile de app', async (t) => {
  const s = setup(t, { items: [item({ id: 'app' }), item({ id: 'app-m' })] });
  savePending(s.pendingDir, 'app', { desk: 'bureau-app', phone: 'mobile-app', sha: 'a'.repeat(40) });
  savePending(s.pendingDir, 'app-m', { desk: 'bureau-app-m', phone: 'mobile-app-m', sha: 'b'.repeat(40) });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const handled = await handleVitrineRoute(req, res, url, {
      toolRoot: ROOT,
      file: s.file,
      dataDir: s.base,
      getConfig: () => true,
      getProjects: () => [],
      readJsonBody: async () => ({}),
      sendJson: (r, status, data) => {
        r.writeHead(status, { 'Content-Type': 'application/json' });
        r.end(JSON.stringify(data));
      },
      isBusy: () => false,
      launch: () => {},
    });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const vitrineJs = fs.readFileSync(path.join(ROOT, 'public', 'vitrine.js'), 'utf8');
  assert.match(vitrineJs, /\/api\/vitrine\/pending\/\$\{encodeURIComponent\(item\.id\)\}\/\$\{kind\}\.webp/);

  for (const [route, expected] of [
    ['/api/vitrine/pending/app/desk.webp', 'bureau-app'],
    ['/api/vitrine/pending/app/phone.webp', 'mobile-app'],
    ['/api/vitrine/pending/app-m/desk.webp', 'bureau-app-m'],
    ['/api/vitrine/pending/app-m/phone.webp', 'mobile-app-m'],
  ]) {
    const res = await fetch(`${baseUrl}${route}`);
    assert.equal(res.status, 200, route);
    assert.equal(await res.text(), expected, route);
  }
});
