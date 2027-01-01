// Essaim, tournoi, file d'une Cure, contagion et épreuve du réel.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addMotif, loadMotifs, MOTIF_MARKER, parseMotifLine } from '../lib/contagion.mjs';
import { findBrowser } from '../lib/capture.mjs';
import { isLocalUrl, probe, runTrial, toFindings, trialConfig } from '../lib/epreuve.mjs';
import { buildQueue, nextSteps } from '../lib/queue.mjs';
import { deservesTournament, keepDelivered, pickWave, pickWinner, planJobs, relayLine } from '../scripts/essaim.mjs';
import { FIXED, GOOD_TEST, repo } from './renfort-outils.mjs';

const ESSAIM = path.join(import.meta.dirname, '..', 'scripts', 'essaim.mjs');
const constat = (id, extra = {}) => ({ id, titre: `Défaut ${id}`, domaine: 'bugs', gravite: 'moyenne', fichier: `src/${id}.mjs:1`, probleme: 'p', scenario: 's', correction: '', etat: 'ouvert', essais: 0, ...extra });

test('essaim : vague sans deux constats du même fichier, les plus graves d’abord', () => {
  const list = [constat('c1'), constat('c2', { gravite: 'critique', fichier: 'src/a.mjs:4' }), constat('c3', { fichier: 'src/a.mjs:90' }), constat('c4', { etat: 'corrigé' }), constat('c5')];
  assert.deepEqual(pickWave(list, 3).map((c) => c.id), ['c2', 'c1', 'c5']);
  // Un agent libre prend un autre défaut du même fichier plutôt que de rester inactif.
  assert.deepEqual(pickWave(list, 4).map((c) => c.id), ['c2', 'c1', 'c5', 'c3']);
  assert.deepEqual(pickWave(list.filter((c) => c.fichier.startsWith('src/a')), 3).map((c) => c.id), ['c2', 'c3']);
  assert.equal(deservesTournament(list[1], ['claude']), false);
  assert.equal(deservesTournament(list[1], ['claude', 'codex']), true);
  assert.equal(deservesTournament(list[0], ['claude', 'codex']), false);
  assert.equal(pickWinner([{ n: 1, points: 1, lignes: 5 }, { n: 2, points: 2, lignes: 50 }, { n: 3, points: 2, lignes: 9 }]).n, 3);
  assert.equal(relayLine('agent 1', '=== Résultat : commit ==='), '[agent 1] → Résultat : commit');
  assert.match(relayLine('agent 1', '__AIM_USAGE__ {}'), /^__AIM_USAGE__/);
});

test('essaim : les défauts moins graves que le réglage ne sont pas corrigés', () => {
  const list = [constat('c1', { gravite: 'basse' }), constat('c2'), constat('c3', { gravite: 'haute' })];
  assert.deepEqual(pickWave(list, 3, 'moyenne').map((c) => c.id), ['c3', 'c2']);
  assert.deepEqual(pickWave(list, 3, 'haute').map((c) => c.id), ['c3']);
  assert.equal(pickWave(list, 3, 'basse').length, 3);
});

test('essaim : un tournoi laisse les autres agents avancer sur les défauts suivants', () => {
  const wave = [constat('c1', { gravite: 'critique' }), constat('c2'), constat('c3')];
  const plan = (agents, engines = ['claude', 'codex', 'agy']) => planJobs(wave, engines, agents, 'claude').map((j) => `${j.c.id}:${j.p}${j.tournoi ? '*' : ''}`);
  assert.deepEqual(plan(3), ['c1:claude*', 'c1:codex*', 'c2:claude']);
  assert.deepEqual(plan(4), ['c1:claude*', 'c1:codex*', 'c1:agy*', 'c2:claude']);
  assert.deepEqual(plan(2), ['c1:claude*', 'c1:codex*']);
  assert.deepEqual(plan(3, ['claude']), ['c1:claude', 'c2:claude', 'c3:claude']);
});

test('essaim : une correction livrée mais non intégrée peut être reprise', (t) => {
  const s = repo(t, `${`fs.writeFileSync('src/calcul.mjs', ${JSON.stringify(FIXED)}); fs.writeFileSync('test/calcul.test.mjs', ${JSON.stringify(GOOD_TEST)});`} resume('fix(calcul): respecte le plafond');`);
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1')] }));
  s.write('livre/travail.patch', 'diff --git a/note.txt b/note.txt\nnew file mode 100644\n--- /dev/null\n+++ b/note.txt\n@@ -0,0 +1 @@\n+livré\n');
  const id = keepDelivered(path.join(s.dir, 'livre'), s.dir, { constat: constat('c1'), provider: 'claude', model: null, reason: 'conflit' });
  fs.rmSync(path.join(s.dir, 'livre'), { recursive: true });
  const r = s.run(['--retry', id]);
  assert.equal(r.status, 0, r.out);
  assert.equal(s.data('cure.json').constats[0].etat, 'corrigé');
  assert.match(s.prompts()[0], /\+livré/, 'le correctif gardé sert de point de départ');
});

const TWO = `const id = prompt.match(/Défaut (c\\d)/)[1];
fs.writeFileSync('src/' + id + '.mjs', 'export const v = 2;\\n');
fs.writeFileSync('test/' + id + '.test.mjs', "import test from 'node:test'; import assert from 'node:assert/strict'; import { v } from '../src/" + id + ".mjs'; test('v', () => assert.equal(v, 2));");
resume('fix(' + id + '): corrige la valeur');`;

test('essaim : deux corrections en parallèle, intégrées une par une avec leur preuve', (t) => {
  const s = repo(t, TWO);
  s.write('src/c1.mjs', 'export const v = 1;\n');
  s.write('src/c2.mjs', 'export const v = 1;\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'sources');
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1'), constat('c2')] }));
  const r = s.run(['--agents', '2', '--provider', 'claude', '--model', 'sonnet'], {}, ESSAIM);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /=== Résultat : commit ===\s+2 correction\(s\) intégrée\(s\) sur 2/);
  assert.equal(r.stdout.match(/^=== Résultat/gm).length, 1, 'un seul résultat pour le serveur');
  assert.equal(s.git('rev-list', '--count', 'HEAD').trim(), '4');
  assert.deepEqual(s.data('cure.json').constats.map((c) => [c.etat, c.preuve]), [['corrigé', 'prouvee'], ['corrigé', 'prouvee']]);
  assert.equal(s.data('state.json').history.length, 2);
  assert.equal(s.git('status', '--porcelain'), '');
  assert.deepEqual(s.data('ateliers.json'), []);
});

test('essaim : deux travaux sur le même fichier, le second en conflit reste à faire', (t) => {
  const s = repo(t, `const id = prompt.match(/Défaut (c\\d)/)[1]; fs.writeFileSync('src/calcul.mjs', 'export const plafonner = (n) => n; // ' + id + '\\n'); resume('refactor(calcul): version ' + id);`);
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1'), constat('c2')] }));
  const r = s.run(['--agents', '2', '--provider', 'claude'], {}, ESSAIM);
  assert.match(r.out, /1 correction\(s\) intégrée\(s\) sur 2, 1 en conflit/, r.out);
  assert.deepEqual(s.data('cure.json').constats.map((c) => c.etat), ['corrigé', 'ouvert']);
  assert.equal(s.git('status', '--porcelain'), '');
});

test('tournoi : la solution qui passe les tests de l’autre l’emporte', (t) => {
  // Claude corrige à moitié et ne teste que ce cas ; Codex corrige tout et teste tout.
  const s = repo(t, `const entier = process.env.FAUX_NOM === 'codex';
fs.writeFileSync('src/calcul.mjs', 'export const plafonner = (n, max) => (' + (entier ? 'n > max' : 'n === 9') + ' ? max : n);\\n');
fs.writeFileSync('test/' + process.env.FAUX_NOM + '.test.mjs', "import test from 'node:test'; import assert from 'node:assert/strict'; import { plafonner } from '../src/calcul.mjs'; test('p', () => { assert.equal(plafonner(9, 5), 5); " + (entier ? 'assert.equal(plafonner(8, 5), 5);' : '') + ' });');
resume('fix(calcul): plafond par ' + process.env.FAUX_NOM);`);
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1', { gravite: 'critique' })] }));
  const r = s.run(['--agents', '2', '--tournoi', 'claude,codex', '--provider', 'claude'], {}, ESSAIM);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /claude ne passe pas les tests de codex/);
  assert.match(r.out, /codex passe les tests de claude/);
  assert.match(s.git('log', '-1', '--format=%s'), /plafond par codex/);
  assert.equal(s.git('rev-list', '--count', 'HEAD').trim(), '2');
  assert.deepEqual(s.data('state.json').history.map((h) => h.outcome).sort(), ['commit', 'écarté au tournoi']);
});

test('essaim : projet inadapté (workspaces), repli sur une correction à la fois', (t) => {
  const s = repo(t, TWO);
  s.write('package.json', JSON.stringify({ type: 'module', workspaces: ['a'], scripts: { test: 'node --test' } }));
  s.write('src/c1.mjs', 'export const v = 1;\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'workspaces');
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1')] }));
  const r = s.run(['--agents', '2', '--provider', 'claude'], {}, ESSAIM);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /une correction à la fois/);
  assert.equal(s.data('cure.json').constats[0].etat, 'corrigé');
});

const PROJECTS = [{ id: 'a', name: 'A', path: '/a' }, { id: 'b', name: 'B', path: '/b' }];

test('file d’une Cure : phases dans l’ordre, épreuve seulement si une démonstration existe', () => {
  const base = { mode: 'cure', projects: ['a'], catalogIterations: 5, runIssues: true, provider: 'claude', review: true, reviewProvider: 'codex' };
  const labels = (p) => buildQueue({ ...base, ...p }, PROJECTS).map((s) => s.label);
  assert.deepEqual(labels({ cure: { corrections: 2, agents: 1 } }), ['Cure : audit complet', 'Cure : correction (1/2)', 'Cure : correction (2/2)', 'Cure : tests renforcés', 'Cure : bilan']);
  const swarm = buildQueue({ ...base, cure: { corrections: 9, agents: 3, tournoi: ['claude', 'codex'], epreuves: ['a'] } }, PROJECTS);
  assert.deepEqual(swarm.map((s) => s.label.replace('Cure : ', '')), ['épreuve du réel', 'audit complet', 'corrections (vague 1/3)', 'corrections (vague 2/3)', 'corrections (vague 3/3)', 'tests renforcés', 'nouvelle épreuve', 'bilan']);
  const resumed = labels({ cure: { corrections: 1, agents: 1, epreuves: ['a'], reprises: ['a'] } });
  assert.deepEqual(resumed, ['Cure : correction (1/1)', 'Cure : tests renforcés', 'Cure : nouvelle épreuve', 'Cure : bilan'], 'reprise : ni audit ni première épreuve');
  const nets = labels({ cure: { corrections: 1, agents: 1, filet: 3 } }).filter((l) => /renforcés/.test(l));
  assert.deepEqual(nets, ['Cure : tests renforcés (1/3)', 'Cure : tests renforcés (2/3)', 'Cure : tests renforcés (3/3)']);
  const args = swarm[2].args.join(' ');
  assert.match(args, /essaim\.mjs --agents 3 --tournoi claude,codex --provider claude .*--review codex/);
  assert.ok(swarm.every((s) => s.kind === 'cure'));
});

test('nextSteps : ordre du projet respecté, limite par moteur, essaim seul sur son moteur', () => {
  const step = (id, projectId, extra = {}) => ({ id, projectId, provider: 'claude', status: 'pending', kind: 'catalog', ...extra });
  const ids = (q, n) => nextSteps(q, n).map((s) => s.id);
  assert.deepEqual(ids([step('1', 'a'), step('2', 'b'), step('3', 'c')], 1), ['1']);
  assert.deepEqual(ids([step('1', 'a'), step('2', 'b'), step('3', 'c')], 2), ['1', '2']);
  assert.deepEqual(ids([step('1', 'a'), step('2', 'a', { provider: 'codex' })], 2), ['1'], 'jamais deux étapes d’un même projet');
  assert.deepEqual(ids([step('1', 'a', { swarm: true, kind: 'cure' }), step('2', 'b')], 2), ['1']);
  // L'audit attend son moteur : la correction du même projet ne passe pas devant avec un autre.
  assert.deepEqual(ids([step('0', 'z', { status: 'running' }), step('1', 'a', { kind: 'cure' }), step('2', 'a', { kind: 'cure', provider: 'codex' })], 1), []);
});

test('contagion : motif lu, dédoublonné et borné aux domaines connus', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aim-motifs-')), 'motifs.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const motif = parseMotifLine(`${MOTIF_MARKER}{"domaine":"bugs","titre":" date \\n inversée ","resume":"r"}`);
  assert.deepEqual(motif, { domaine: 'bugs', titre: 'date inversée', resume: 'r' });
  assert.equal(parseMotifLine(`${MOTIF_MARKER}{"domaine":"autre","titre":"x"}`), null);
  assert.equal(parseMotifLine(`${MOTIF_MARKER}{abîmé`), null);
  assert.equal(addMotif(file, 'p', motif), true);
  assert.equal(addMotif(file, 'p', motif), false);
  assert.equal(loadMotifs(file)[0].projet, 'p');
});

test('épreuve : adresses de ce poste seulement, réglages du projet puis de la vitrine', (t) => {
  assert.equal(isLocalUrl('http://127.0.0.1:3000/'), true);
  for (const bad of ['https://exemple.org', 'http://127.0.0.1.exemple.org', 'http://192.168.1.2', 'file:///c:/x', '']) assert.equal(isLocalUrl(bad), false, bad);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-epreuve-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vitrine = path.join(dir, 'vitrine.json');
  fs.writeFileSync(vitrine, JSON.stringify({ items: [{ projectId: 'p', capture: { start: 'npm run demo', url: 'http://localhost:4000', steps: '' } }, { projectId: 'q', capture: { start: 'x', url: 'https://exemple.org' } }] }));
  assert.equal(trialConfig({ id: 'p', path: dir }, vitrine).commande, 'npm run demo');
  assert.equal(trialConfig({ id: 'q', path: dir }, vitrine), null, 'jamais une adresse distante');
  assert.equal(trialConfig({ id: 'z', path: dir }, vitrine), null);
});

test('épreuve : requêtes piégées sur un serveur vulnérable, puis sur un serveur sain', async (t) => {
  const serve = async (handler) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return `http://127.0.0.1:${server.address().port}`;
  };
  const bad = await serve((req, res) => {
    if (req.url === '/.env') return res.end('SECRET_KEY=1\n');
    if (req.url.includes('%E0')) { res.statusCode = 500; return res.end(); }
    res.setHeader('Content-Type', 'text/html');
    return res.end(`<p>${decodeURIComponent(req.url)}</p>`);
  });
  const titles = (await probe(bad)).map((f) => f.titre).join('\n');
  for (const re of [/\.env accessible/, /Erreur 500/, /renvoyé tel quel/, /En-têtes de sécurité/]) assert.match(titles, re);
  const good = await serve((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 404, { 'Content-Security-Policy': "default-src 'self'", 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/html' });
    res.end('<p>ok</p>');
  });
  assert.deepEqual(await probe(good), []);
});

test('épreuve : une erreur de page ne donne qu’un constat', () => {
  const p = { type: 'exception', text: 'TypeError: x', page: '/a', where: 'http://127.0.0.1:1/app.js:3' };
  const list = toFindings({ pages: [{ page: '/a', ms: 4000, ko: 10, requetes: 1, sansNom: 2 }], problems: [p, { ...p, page: '/b' }], probes: [] });
  assert.deepEqual(list.map((c) => [c.domaine, c.gravite]), [['bugs', 'haute'], ['performance', 'moyenne'], ['interface', 'basse']]);
  assert.equal(list[0].fichier, 'app.js:3');
});

test('épreuve complète : vraie page, vrai navigateur, aucune écriture reçue par le serveur', { skip: !findBrowser() && 'aucun navigateur sur ce poste' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-demo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  fs.writeFileSync(path.join(dir, 'demo.cjs'), `const fs = require('node:fs');
require('node:http').createServer((req, res) => {
  if (req.method !== 'GET') { fs.writeFileSync('ecriture.txt', req.method); return res.end(); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.url === '/deux') return res.end('<h1>Deux</h1><button onclick="inconnu()">Casser</button>');
  res.end('<a href="/deux">Suite</a><input id="nom" aria-label="Nom"><p id="p"></p><button onclick="document.getElementById(\\'p\\').innerHTML = nom.value">Voir</button><button onclick="fetch(\\'/x\\', { method: \\'POST\\' })">Écrire</button>');
}).listen(process.env.PORT, '127.0.0.1');`);
  const result = await runTrial({ config: { commande: 'node demo.cjs', url: `http://127.0.0.1:${port}/`, etapes: '' }, cwd: dir, log: () => {} });
  assert.deepEqual(result.pages.map((p) => p.page), ['/', '/deux']);
  const titles = result.constats.map((c) => c.titre).join('\n');
  assert.match(titles, /Code exécuté depuis un champ/);
  assert.match(titles, /inconnu is not defined/);
  assert.ok(!fs.existsSync(path.join(dir, 'ecriture.txt')), 'les requêtes d’écriture sont bloquées');
});

test('essaim : le correctif refusé dans un atelier est conservé dans le projet', (t) => {
  const s = repo(t, "fs.writeFileSync('src/calcul.mjs', 'export const casse = ;\\n'); resume('fix(calcul): essai');");
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1')] }));
  const r = s.run(['--agents', '1', '--provider', 'claude'], { AIM_MAX_RETRIES: '0' }, ESSAIM);
  assert.match(r.out, /0 correction\(s\) intégrée\(s\) sur 1\. En échec : « Défaut c1 » \(.+\)\./, r.out);
  const id = r.out.match(/patches\/([\w-]+)\.patch/)[1];
  assert.match(s.read(`.auto-improve/patches/${id}.patch`), /export const casse/);
  assert.equal(s.data(`patches/${id}.json`).taskId, 'cure-c1');
  assert.deepEqual(s.data('ateliers.json'), []);
});

test('essaim : le travail coupé par le quota dans un atelier est sauvegardé dans le projet', (t) => {
  const s = repo(t, "fs.writeFileSync('src/calcul.mjs', '// travail en cours\\n'); process.stderr.write(\"You've hit your 5-hour limit · resets 10pm (Europe/Zurich)\\n\"); process.exitCode = 1;");
  s.write('.auto-improve/cure.json', JSON.stringify({ debut: 'x', constats: [constat('c1')] }));
  const r = s.run(['--agents', '1', '--provider', 'claude'], {}, ESSAIM);
  const backup = r.out.match(/git apply (\S+)/)?.[1];
  assert.ok(backup, r.out);
  assert.match(s.read(backup), /travail en cours/);
});

test('un descendant impossible à arrêter ne retient pas le processus', { skip: process.platform !== 'win32' && 'taskkill : Windows seulement' }, () => {
  // PATH vide : taskkill est introuvable, comme lorsqu'un bac à sable le refuse.
  const script = `import { spawn } from 'node:child_process';
    import { killTree } from ${JSON.stringify(new URL('../lib/capture.mjs', import.meta.url).href)};
    const child = spawn('"' + process.execPath + '" -e "setTimeout(() => {}, 20000)"', { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {});
    setTimeout(() => { process.env.PATH = ''; killTree(child); }, 800);`;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 10_000, 'le processus se termine sans attendre le descendant');
});
